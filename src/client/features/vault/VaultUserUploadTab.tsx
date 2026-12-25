import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  Bell,
  BellOff,
  Check,
  Clock,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { VaultFileRecord, VaultShareSummary } from '../../../shared/types';
import type {
  VaultShareUpdatePayload,
  VaultStorageBackend,
  VaultUploadRequestCreatePayload,
  VaultUserUploadStatusResponse,
} from '../../../shared/vault-upload-types';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { qrToSvgPath } from '../../lib/qr-svg';
import { useRouter } from '../../lib/router';
import { VaultUploader } from './VaultUploader';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

const CAPACITY_OPTIONS: ReadonlyArray<{ label: string; bytes: number }> = [
  { label: '200 MiB', bytes: 200 * MIB },
  { label: '1 GiB', bytes: 1 * GIB },
  { label: '2 GiB', bytes: 2 * GIB },
  { label: '5 GiB', bytes: 5 * GIB },
];

const DURATION_OPTIONS: ReadonlyArray<{ label: string; days: number }> = [
  { label: '1 天', days: 1 },
  { label: '7 天', days: 7 },
  { label: '30 天', days: 30 },
  { label: '90 天', days: 90 },
];

const SHARE_DURATION_PRESETS: ReadonlyArray<{ label: string; hours: number }> = [
  { label: '24 小时', hours: 24 },
  { label: '7 天', hours: 168 },
  { label: '30 天', hours: 720 },
];

const EXTEND_PRESETS: ReadonlyArray<{ label: string; hours: number }> = [
  { label: '不延期', hours: 0 },
  { label: '+24 小时', hours: 24 },
  { label: '+7 天', hours: 168 },
  { label: '+30 天', hours: 720 },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < GIB) return `${(bytes / MIB).toFixed(2)} MiB`;
  return `${(bytes / GIB).toFixed(2)} GiB`;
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
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('zh-CN');
  }
}

function formatExpiryCountdown(expiresAt: string | null | undefined, nowMs: number): string {
  if (!expiresAt) return '长期有效';
  const diff = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(diff)) return '长期有效';
  if (diff <= 0) return '已到期';
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `剩余 ${days} 天 ${hours} 小时`;
  if (hours > 0) return `剩余 ${hours} 小时 ${mins} 分`;
  return `剩余 ${Math.max(1, mins)} 分钟`;
}

function resolveFileBackend(file: VaultFileRecord): VaultStorageBackend {
  if (file.storageBackend === 'gdrive' || file.r2Key.startsWith('gdrive://')) {
    return 'gdrive';
  }
  return 'r2';
}

function isShareActive(share: VaultShareSummary, nowMs: number): boolean {
  if (share.revokedAt) return false;
  if (share.downloads >= share.maxDownloads) return false;
  const expMs = Date.parse(share.expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  return true;
}

function shareStatusLabel(share: VaultShareSummary, nowMs: number): string {
  if (share.revokedAt) return '已撤销';
  if (share.downloads >= share.maxDownloads) return '次数已用尽';
  const expMs = Date.parse(share.expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return '已过期';
  return '生效中';
}

async function copyTextToClipboard(text: string): Promise<boolean> {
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

type IssuedShareInfo = {
  passcode: string;
  share: VaultShareSummary;
};

type ShareEditDraft = {
  extendHours: number;
  maxDownloads: string;
  note: string;
  notifyOnRedeem: boolean;
};

export function VaultUserUploadTab() {
  const { user, isAdmin, loading: authLoading, openAuthDialog } = useAuth();
  const { navigate } = useRouter();
  const isAuthenticated = Boolean(user || isAdmin);

  const requestFormHeadingId = useId();
  const reasonInputId = useId();
  const reasonHelpId = useId();
  const reasonErrorId = useId();
  const searchInputId = useId();

  const reasonInputRef = useRef<HTMLTextAreaElement>(null);

  const [status, setStatus] = useState<VaultUserUploadStatusResponse | null>(null);
  const [files, setFiles] = useState<VaultFileRecord[]>([]);
  const [shares, setShares] = useState<VaultShareSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Request permission form state
  const [requestReason, setRequestReason] = useState('');
  const [reasonTouched, setReasonTouched] = useState(false);
  const [reasonError, setReasonError] = useState('');
  const [desiredBytes, setDesiredBytes] = useState<number>(1 * GIB);
  const [desiredDays, setDesiredDays] = useState<number>(7);
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [cancellingRequest, setCancellingRequest] = useState(false);

  // My files toolbar & item action states
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRenameId, setSavingRenameId] = useState<string | null>(null);
  const [confirmDeleteFileId, setConfirmDeleteFileId] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);

  // Share drawer & creation state (scoped per file)
  const [openShareFileId, setOpenShareFileId] = useState<string | null>(null);
  const [shareMaxDownloads, setShareMaxDownloads] = useState('5');
  const [shareExpiresHours, setShareExpiresHours] = useState('24');
  const [shareCustomPasscode, setShareCustomPasscode] = useState('');
  const [shareNote, setShareNote] = useState('');
  const [shareNotifyOnRedeem, setShareNotifyOnRedeem] = useState(true);
  const [creatingShare, setCreatingShare] = useState(false);
  const [shareFormError, setShareFormError] = useState('');
  const [issuedByFileId, setIssuedByFileId] = useState<Record<string, IssuedShareInfo>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Inline share edit & revoke states
  const [editingShareId, setEditingShareId] = useState<string | null>(null);
  const [shareEditDraft, setShareEditDraft] = useState<ShareEditDraft | null>(null);
  const [savingShareId, setSavingShareId] = useState<string | null>(null);
  const [confirmRevokeShareId, setConfirmRevokeShareId] = useState<string | null>(null);
  const [revokingShareId, setRevokingShareId] = useState<string | null>(null);

  const loadVaultData = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isAuthenticated) {
        setStatus(null);
        setFiles([]);
        setShares([]);
        return;
      }
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMessage('');
      try {
        const nextStatus = await apiJson<VaultUserUploadStatusResponse>('/api/vault/my/status', {
          cache: 'no-store',
        });
        setStatus(nextStatus);
        setNowMs(Date.now());

        const shouldFetchFiles =
          Boolean(user) ||
          nextStatus.canUpload ||
          Boolean(nextStatus.grant && nextStatus.grant.usedFiles > 0);
        if (shouldFetchFiles) {
          try {
            const myRes = await apiJson<{
              files?: VaultFileRecord[];
              shares?: VaultShareSummary[];
            }>('/api/vault/my/files', { cache: 'no-store' });
            setFiles(Array.isArray(myRes.files) ? myRes.files : []);
            setShares(Array.isArray(myRes.shares) ? myRes.shares : []);
          } catch (filesErr) {
            // Gracefully handle legacy password-only admin without a registered user row
            if (isAdmin && !user) {
              setFiles([]);
              setShares([]);
            } else {
              throw filesErr;
            }
          }
        } else {
          setFiles([]);
          setShares([]);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : '加载密匣上传状态失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isAdmin, isAuthenticated, user],
  );

  useEffect(() => {
    if (authLoading) return;
    void loadVaultData();
  }, [authLoading, loadVaultData]);

  // Keep expiry countdown ticking softly when an expiry timestamp is visible
  const activeExpiryIso = status?.effectiveLimits?.expiresAt ?? status?.grant?.expiresAt ?? null;
  useEffect(() => {
    if (!activeExpiryIso) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [activeExpiryIso]);

  const markCopied = (key: string, statusText: string) => {
    setCopiedKey(key);
    setFeedback(statusText);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2200);
  };

  const validateReason = (value: string): string => {
    const trimmed = value.trim();
    if (trimmed.length < 2) return '请简要说明上传用途（至少 2 个字）。';
    if (trimmed.length > 300) return '申请说明请控制在 300 字以内。';
    return '';
  };

  const handleSubmitRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRequest) return;
    setReasonTouched(true);
    const errText = validateReason(requestReason);
    if (errText) {
      setReasonError(errText);
      reasonInputRef.current?.focus();
      return;
    }

    setSubmittingRequest(true);
    setReasonError('');
    setErrorMessage('');
    setFeedback('');
    try {
      const payload: VaultUploadRequestCreatePayload = {
        reason: requestReason.trim(),
        desiredBytes,
        desiredDays,
        preferredBackend: 'auto',
      };
      await apiJson('/api/vault/my/request', {
        method: 'POST',
        json: payload,
      });
      setRequestReason('');
      setReasonTouched(false);
      setFeedback('已提交上传权限申请，管理员审批后将通过站内通知告知。');
      await loadVaultData({ silent: true });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '提交上传权限申请失败');
    } finally {
      setSubmittingRequest(false);
    }
  };

  const handleCancelRequest = async () => {
    if (cancellingRequest) return;
    setCancellingRequest(true);
    setErrorMessage('');
    setFeedback('');
    try {
      await apiJson('/api/vault/my/request', { method: 'DELETE' });
      setFeedback('已撤回待审核的上传申请。');
      await loadVaultData({ silent: true });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '撤回申请失败');
    } finally {
      setCancellingRequest(false);
    }
  };

  const handleStartRename = (file: VaultFileRecord) => {
    setRenamingFileId(file.id);
    setRenameDraft(file.name);
    setErrorMessage('');
  };

  const handleSaveRename = async (file: VaultFileRecord) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setErrorMessage('文件名不能为空。');
      return;
    }
    if (trimmed === file.name) {
      setRenamingFileId(null);
      return;
    }
    setSavingRenameId(file.id);
    setErrorMessage('');
    setFeedback('');
    try {
      const res = await apiJson<{ file: VaultFileRecord }>(
        `/api/vault/files/${encodeURIComponent(file.id)}`,
        {
          method: 'PATCH',
          json: { name: trimmed },
        },
      );
      const updated = res.file;
      setFiles((prev) => prev.map((item) => (item.id === file.id ? { ...item, ...updated } : item)));
      setShares((prev) =>
        prev.map((share) => (share.fileId === file.id ? { ...share, fileName: updated.name } : share)),
      );
      setRenamingFileId(null);
      setFeedback(`已将文件重命名为「${updated.name}」。`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '重命名文件失败');
    } finally {
      setSavingRenameId(null);
    }
  };

  const handleDeleteFile = async (file: VaultFileRecord) => {
    if (deletingFileId) return;
    setDeletingFileId(file.id);
    setConfirmDeleteFileId(null);
    setErrorMessage('');
    setFeedback('');
    try {
      await apiJson(`/api/vault/files/${encodeURIComponent(file.id)}`, {
        method: 'DELETE',
      });
      if (openShareFileId === file.id) {
        setOpenShareFileId(null);
      }
      setFeedback(`已删除文件「${file.name}」，关联口令已失效并释放对应配额。`);
      await loadVaultData({ silent: true });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '删除文件失败');
    } finally {
      setDeletingFileId(null);
    }
  };

  const handleToggleSharePanel = (fileId: string) => {
    setShareFormError('');
    setEditingShareId(null);
    setShareEditDraft(null);
    setConfirmRevokeShareId(null);
    setOpenShareFileId((prev) => (prev === fileId ? null : fileId));
  };

  const handleCreateShare = async (event: FormEvent, file: VaultFileRecord) => {
    event.preventDefault();
    if (creatingShare) return;
    setShareFormError('');
    setErrorMessage('');
    setFeedback('');

    const parsedMax = Math.max(1, Math.min(999, Math.trunc(Number(shareMaxDownloads) || 5)));
    const parsedHours = Math.max(1, Math.min(8760, Number(shareExpiresHours) || 24));
    const trimmedPasscode = shareCustomPasscode.trim();
    if (trimmedPasscode && !/^[A-Za-z0-9]{6}$/.test(trimmedPasscode)) {
      setShareFormError('自定义口令必须为 6 位数字或字母（留空将自动生成）。');
      return;
    }

    setCreatingShare(true);
    try {
      const res = await apiJson<{ share: VaultShareSummary; passcode: string }>(
        '/api/vault/shares',
        {
          method: 'POST',
          json: {
            fileId: file.id,
            maxDownloads: parsedMax,
            expiresIn: Math.max(60, Math.round(parsedHours * 3600)),
            ...(trimmedPasscode ? { passcode: trimmedPasscode } : {}),
            note: shareNote.trim(),
            notifyOnRedeem: shareNotifyOnRedeem,
          },
        },
      );
      setIssuedByFileId((prev) => ({ ...prev, [file.id]: res }));
      setShareCustomPasscode('');
      setShareNote('');
      setFeedback(`已为「${file.name}」生成 6 位取件口令：${res.passcode}`);
      await loadVaultData({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成分享口令失败';
      setShareFormError(msg);
    } finally {
      setCreatingShare(false);
    }
  };

  const handleStartEditShare = (share: VaultShareSummary) => {
    setEditingShareId(share.id);
    setConfirmRevokeShareId(null);
    setShareEditDraft({
      extendHours: 0,
      maxDownloads: String(share.maxDownloads),
      note: share.note ?? '',
      notifyOnRedeem: Boolean(share.notifyOnRedeem),
    });
  };

  const handleSaveShareEdit = async (share: VaultShareSummary) => {
    if (!shareEditDraft || savingShareId) return;
    const minDownloads = Math.max(1, share.downloads);
    const nextMax = Math.trunc(Number(shareEditDraft.maxDownloads));
    if (!Number.isFinite(nextMax) || nextMax < minDownloads || nextMax > 999) {
      setErrorMessage(`提取次数上限需为 ${minDownloads}～999 的整数。`);
      return;
    }

    const payload: VaultShareUpdatePayload = {
      maxDownloads: nextMax,
      note: shareEditDraft.note.trim().slice(0, 200),
      notifyOnRedeem: shareEditDraft.notifyOnRedeem,
    };
    if (shareEditDraft.extendHours > 0) {
      const baseMs = Math.max(Date.now(), Date.parse(share.expiresAt) || Date.now());
      payload.expiresAt = new Date(baseMs + shareEditDraft.extendHours * 3600_000).toISOString();
    }

    setSavingShareId(share.id);
    setErrorMessage('');
    setFeedback('');
    try {
      const res = await apiJson<{ share: VaultShareSummary }>(
        `/api/vault/shares/${encodeURIComponent(share.id)}`,
        {
          method: 'PATCH',
          json: payload,
        },
      );
      setShares((prev) => prev.map((item) => (item.id === share.id ? res.share : item)));
      setEditingShareId(null);
      setShareEditDraft(null);
      setFeedback('已更新该分享口令的有效期、次数与通知设置。');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '更新分享设置失败');
    } finally {
      setSavingShareId(null);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    if (revokingShareId) return;
    setRevokingShareId(shareId);
    setConfirmRevokeShareId(null);
    setErrorMessage('');
    setFeedback('');
    try {
      await apiJson(`/api/vault/shares/${encodeURIComponent(shareId)}/revoke`, {
        method: 'POST',
        json: {},
      });
      setFeedback('已撤销该分享口令，对方将无法再使用原口令提取。');
      await loadVaultData({ silent: true });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '撤销分享失败');
    } finally {
      setRevokingShareId(null);
    }
  };

  const sharesByFileId = useMemo(() => {
    const map = new Map<string, VaultShareSummary[]>();
    for (const share of shares) {
      const list = map.get(share.fileId) ?? [];
      list.push(share);
      map.set(share.fileId, list);
    }
    return map;
  }, [shares]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter((file) => {
      const backend = resolveFileBackend(file);
      return (
        file.name.toLowerCase().includes(q) ||
        file.sha256.toLowerCase().includes(q) ||
        backend.includes(q) ||
        (backend === 'gdrive' && '谷歌云盘'.includes(q))
      );
    });
  }, [files, searchQuery]);

  // Auth loading placeholder
  if (authLoading) {
    return (
      <section className="rounded-[24px] border border-hairline bg-surface/90 p-8 text-center shadow-md backdrop-blur-md">
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-ink-muted" aria-hidden="true" />
        <p className="mt-3 mb-0 text-[13.5px] text-ink-muted">正在确认账号登录状态……</p>
      </section>
    );
  }

  // State 1: Not logged in
  if (!isAuthenticated) {
    return (
      <section
        aria-label="登录以使用密匣上传"
        className="rounded-[24px] border border-hairline bg-paper p-6 text-center shadow-md sm:p-8"
      >
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-hairline bg-surface text-accent">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="mt-4 mb-0 text-[19px] font-medium text-ink">登录后申请或使用密匣上传</h2>
        <p className="mx-auto mt-2.5 mb-0 max-w-[460px] text-[13.5px] leading-relaxed text-ink-muted">
          文件密匣实行「账号登录 + 管理员放行」机制，未获放行前不会触发任何存储写入。获批后可分片上传大文件、随时重命名或清理，并生成 6 位取件口令与取件回执通知。
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              openAuthDialog({
                tab: 'login',
                reason: '登录后可申请或使用文件密匣上传功能',
              })
            }
            className="pill-cta-primary min-h-[44px] px-6 text-[14px]"
          >
            登录账号
          </button>
          <button
            type="button"
            onClick={() =>
              openAuthDialog({
                tab: 'register',
                reason: '注册账号后可提交文件密匣上传放行申请',
              })
            }
            className="pill-cta-secondary min-h-[44px] px-5 text-[14px]"
          >
            注册新账号
          </button>
        </div>
      </section>
    );
  }

  // Initial status loading
  if (loading && !status) {
    return (
      <section className="rounded-[24px] border border-hairline bg-surface/90 p-8 text-center shadow-md backdrop-blur-md">
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-ink-muted" aria-hidden="true" />
        <p className="mt-3 mb-0 text-[13.5px] text-ink-muted">正在加载个人密匣放行状态与文件……</p>
      </section>
    );
  }

  const grant = status?.grant ?? null;
  const latestRequest = status?.latestRequest ?? null;
  const limits = status?.effectiveLimits ?? null;
  const effectiveBackend: VaultStorageBackend = status?.effectiveBackend ?? 'r2';
  const canUpload = Boolean(status?.canUpload);
  const allowUserRequests = Boolean(status?.allowUserRequests);
  const hasPendingRequest = latestRequest?.status === 'pending';

  const grantExpired = Boolean(
    grant &&
      (grant.expired ||
        (grant.expiresAt && Number.isFinite(Date.parse(grant.expiresAt)) && Date.parse(grant.expiresAt) <= nowMs)),
  );
  const grantRevoked = grant?.status === 'revoked';

  const bytesUsedPct =
    limits && limits.maxTotalBytes > 0
      ? Math.min(100, Math.round((limits.usedBytes / limits.maxTotalBytes) * 100))
      : 0;
  const filesUsedPct =
    limits && limits.maxFiles > 0
      ? Math.min(100, Math.round((limits.usedFiles / limits.maxFiles) * 100))
      : 0;
  const fileQuotaFull = Boolean(limits && limits.remainingFiles <= 0);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="space-y-6">
      {feedback && (
        <p
          role="status"
          aria-live="polite"
          className="m-0 rounded-[16px] border border-accent/35 bg-surface/90 px-4 py-3 text-[13px] text-ink backdrop-blur-sm"
        >
          {feedback}
        </p>
      )}
      {errorMessage && (
        <p
          role="alert"
          className="m-0 rounded-[16px] border border-postmark/35 bg-surface/90 px-4 py-3 text-[13px] text-postmark backdrop-blur-sm"
        >
          {errorMessage}
        </p>
      )}

      {/* State 2A: Authenticated but NOT currently approved to upload */}
      {status && !canUpload && (
        <section
          aria-label="密匣上传放行状态"
          className="rounded-[24px] border border-hairline bg-paper p-5 shadow-md sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={[
                  'mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border',
                  hasPendingRequest
                    ? 'border-accent/30 bg-accent/10 text-accent'
                    : grantRevoked || grantExpired || latestRequest?.status === 'rejected'
                      ? 'border-postmark/30 bg-postmark/10 text-postmark'
                      : 'border-hairline bg-surface text-ink-muted',
                ].join(' ')}
              >
                {hasPendingRequest ? (
                  <Clock className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="m-0 text-[17.5px] font-medium text-ink">
                    {hasPendingRequest
                      ? '上传权限申请审核中'
                      : grantRevoked
                        ? '密匣上传授权已被撤销'
                        : grantExpired
                          ? '密匣上传授权已到期'
                          : latestRequest?.status === 'rejected'
                            ? '上次上传权限申请未获通过'
                            : '需管理员放行后方可上传'}
                  </h2>
                  <span
                    className={[
                      'rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                      hasPendingRequest
                        ? 'bg-accent/15 text-accent'
                        : grantRevoked || grantExpired || latestRequest?.status === 'rejected'
                          ? 'bg-postmark/15 text-postmark'
                          : 'bg-surface text-ink-muted',
                    ].join(' ')}
                  >
                    {hasPendingRequest
                      ? '待审批'
                      : grantRevoked
                        ? '已撤销'
                        : grantExpired
                          ? '已过期'
                          : latestRequest?.status === 'rejected'
                            ? '已拒绝'
                            : '未放行'}
                  </span>
                </div>
                <p className="mt-1.5 mb-0 text-[13px] leading-relaxed text-ink-muted">
                  {hasPendingRequest
                    ? '你的上传放行申请已进入整理台审批队列，管理员放行后将第一时间发送站内通知。'
                    : grantRevoked
                      ? '管理员已暂停你账号的密匣上传权限，当前无法发起新上传；如需恢复可重新说明用途提交申请。'
                      : grantExpired
                        ? `你之前的放行授权已于 ${formatLocalDateTime(grant?.expiresAt)} 到期，可重新申请续期。`
                        : latestRequest?.status === 'rejected'
                          ? '你可以根据下方管理员备注调整申请说明后重新提交。'
                          : '为保障云盘与站内存储安全，普通账号需由管理员放行配额后才开放分片上传，获批前不会占用任何存储空间。'}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadVaultData({ silent: true })}
              className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>刷新状态</span>
            </button>
          </div>

          {grant?.note && (grantRevoked || grantExpired) && (
            <div className="font-editorial-serif mt-4 rounded-[14px] border border-postmark/25 bg-surface/75 px-4 py-2.5 text-[13.5px] text-postmark">
              授权备注：{grant.note}
            </div>
          )}

          {latestRequest?.status === 'rejected' && latestRequest.adminNote && (
            <div className="font-editorial-serif mt-4 rounded-[14px] border border-postmark/25 bg-surface/75 px-4 py-2.5 text-[13.5px] text-postmark">
              管理员审批备注：{latestRequest.adminNote}
              {latestRequest.reviewedAt && (
                <span className="tabular-nums-mono ml-2 text-[11.5px] text-ink-muted">
                  （{formatLocalDateTime(latestRequest.reviewedAt)}）
                </span>
              )}
            </div>
          )}

          {/* Pending Request Card */}
          {hasPendingRequest && latestRequest && (
            <div className="mt-5 rounded-[18px] border border-accent/30 bg-surface p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="text-[12px] font-medium text-ink-muted">已提交的申请详情</div>
                  <p className="m-0 whitespace-pre-wrap break-words text-[14px] text-ink">
                    {latestRequest.reason}
                  </p>
                  <div className="tabular-nums-mono flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-muted">
                    <span>期望容量：{formatBytes(latestRequest.desiredBytes)}</span>
                    <span>期望有效：{latestRequest.desiredDays} 天</span>
                    <span>提交时间：{formatLocalDateTime(latestRequest.createdAt)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={cancellingRequest}
                  onClick={() => void handleCancelRequest()}
                  className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] font-medium text-postmark hover:bg-surface-hover disabled:opacity-50"
                >
                  {cancellingRequest ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{cancellingRequest ? '撤回中…' : '撤回申请'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Self-service Request Form */}
          {!hasPendingRequest &&
            (allowUserRequests ? (
              <form
                onSubmit={(e) => void handleSubmitRequest(e)}
                aria-labelledby={requestFormHeadingId}
                noValidate
                className="mt-5 space-y-4 rounded-[18px] border border-hairline bg-surface p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id={requestFormHeadingId} className="m-0 text-[15px] font-medium text-ink">
                    提交上传放行申请
                  </h3>
                  <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                    {status.storage.gdriveReady ? (
                      <>
                        <Cloud className="h-3 w-3 text-accent" aria-hidden="true" />
                        <span>当前优先存储：谷歌云盘</span>
                      </>
                    ) : (
                      <>
                        <HardDrive className="h-3 w-3" aria-hidden="true" />
                        <span>当前存储：R2 密匣</span>
                      </>
                    )}
                  </span>
                </div>

                <div>
                  <label
                    htmlFor={reasonInputId}
                    className="mb-1.5 block text-[12.5px] font-medium text-ink"
                  >
                    上传用途说明 <span aria-hidden="true" className="text-postmark">*</span>
                  </label>
                  <textarea
                    ref={reasonInputRef}
                    id={reasonInputId}
                    name="reason"
                    rows={3}
                    required
                    minLength={2}
                    maxLength={300}
                    value={requestReason}
                    aria-invalid={Boolean(reasonError)}
                    aria-describedby={reasonError ? `${reasonHelpId} ${reasonErrorId}` : reasonHelpId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setRequestReason(next);
                      if (reasonError && !validateReason(next)) {
                        setReasonError('');
                      }
                    }}
                    onBlur={() => {
                      setReasonTouched(true);
                      if (requestReason.trim().length > 0) {
                        setReasonError(validateReason(requestReason));
                      }
                    }}
                    placeholder="例如：与同行伙伴共享川西原图打包，预计上传 2–3 个压缩包，约 600 MB"
                    className="block w-full resize-y rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14px] leading-relaxed text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                  />
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px]">
                    <span id={reasonHelpId} className="text-ink-muted">
                      2–300 字，便于管理员快速评估并匹配放行档位
                    </span>
                    <span className="tabular-nums-mono text-ink-muted">
                      {requestReason.trim().length} / 300
                    </span>
                  </div>
                  {reasonTouched && reasonError && (
                    <p id={reasonErrorId} role="alert" className="mt-1 mb-0 text-[12px] text-postmark">
                      {reasonError}
                    </p>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="mb-2 text-[12.5px] font-medium text-ink">期望可用容量</legend>
                    <div className="flex flex-wrap gap-1.5">
                      {CAPACITY_OPTIONS.map((opt) => {
                        const selected = desiredBytes === opt.bytes;
                        return (
                          <button
                            key={opt.bytes}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setDesiredBytes(opt.bytes)}
                            className={[
                              'tabular-nums-mono min-h-[34px] rounded-full border px-3.5 text-[12.5px] font-medium transition-colors',
                              selected
                                ? 'border-accent bg-cta-bg text-cta-text'
                                : 'border-hairline bg-paper text-ink hover:bg-surface-hover',
                            ].join(' ')}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>

                  <fieldset className="m-0 border-0 p-0">
                    <legend className="mb-2 text-[12.5px] font-medium text-ink">期望放行时长</legend>
                    <div className="flex flex-wrap gap-1.5">
                      {DURATION_OPTIONS.map((opt) => {
                        const selected = desiredDays === opt.days;
                        return (
                          <button
                            key={opt.days}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setDesiredDays(opt.days)}
                            className={[
                              'tabular-nums-mono min-h-[34px] rounded-full border px-3.5 text-[12.5px] font-medium transition-colors',
                              selected
                                ? 'border-accent bg-cta-bg text-cta-text'
                                : 'border-hairline bg-paper text-ink hover:bg-surface-hover',
                            ].join(' ')}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={submittingRequest}
                    className="pill-cta-primary min-h-[42px] px-5 text-[13.5px] disabled:opacity-50"
                  >
                    {submittingRequest ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Send className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{submittingRequest ? '提交中…' : '提交上传放行申请'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-5 rounded-[16px] border border-hairline bg-surface px-4 py-3.5 text-[13px] text-ink-muted">
                管理员当前暂未开放自助申请通道。如需上传大文件，请联系站主在整理台直接为你的账号放行。
              </div>
            ))}
        </section>
      )}

      {/* State 2B: Approved User or Admin — Quota Card + Uploader */}
      {status && canUpload && (
        <>
          <section
            aria-label="个人密匣配额与授权状态"
            className="rounded-[24px] border border-hairline bg-paper p-5 shadow-md sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[17.5px] font-medium text-ink">
                    {isAdmin ? '站主密匣上传通道' : '个人密匣上传已放行'}
                  </h2>
                  <span
                    className={[
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium',
                      effectiveBackend === 'gdrive'
                        ? 'border-accent/30 bg-accent/10 text-accent'
                        : 'border-hairline bg-surface text-ink',
                    ].join(' ')}
                  >
                    {effectiveBackend === 'gdrive' ? (
                      <Cloud className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <HardDrive className="h-3 w-3 text-ink-muted" aria-hidden="true" />
                    )}
                    <span>{effectiveBackend === 'gdrive' ? '谷歌云盘' : 'R2 密匣'}</span>
                  </span>
                </div>

                <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-muted">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {formatExpiryCountdown(limits?.expiresAt ?? grant?.expiresAt ?? null, nowMs)}
                    </span>
                  </span>
                  {(limits?.expiresAt || grant?.expiresAt) && (
                    <span>到期 {formatLocalDateTime(limits?.expiresAt ?? grant?.expiresAt)}</span>
                  )}
                  {limits && <span>单文件上限 {formatBytes(limits.maxFileBytes)}</span>}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isAdmin && (
                  <a
                    href="/admin?tab=vault"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                        return;
                      }
                      e.preventDefault();
                      navigate('/admin?tab=vault');
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-accent/35 bg-surface px-3.5 text-[12px] font-medium text-accent no-underline transition-colors hover:bg-surface-hover"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>前往整理台治理</span>
                  </a>
                )}
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void loadVaultData({ silent: true })}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>刷新</span>
                </button>
              </div>
            </div>

            {grant?.note && (
              <p className="font-editorial-serif mt-3 mb-0 rounded-[12px] border border-hairline bg-surface/75 px-3.5 py-2 text-[13px] text-ink-muted">
                放行备注：{grant.note}
              </p>
            )}

            {limits && (
              <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
                <div className="rounded-[14px] border border-hairline bg-surface px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-medium text-ink">已用容量 / 放行上限</span>
                    <span className="tabular-nums-mono text-ink-muted">
                      {formatBytes(limits.usedBytes)} / {formatBytes(limits.maxTotalBytes)}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={bytesUsedPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="已用容量占比"
                    className="mt-2 h-2 w-full overflow-hidden rounded-full bg-page"
                  >
                    <div
                      className={[
                        'h-full rounded-full transition-[width] duration-300',
                        bytesUsedPct >= 90 ? 'bg-postmark' : 'bg-accent',
                      ].join(' ')}
                      style={{ width: `${bytesUsedPct}%` }}
                    />
                  </div>
                  <div className="tabular-nums-mono mt-1.5 flex items-center justify-between text-[11.5px] text-ink-muted">
                    <span>剩余可用 {formatBytes(limits.remainingBytes)}</span>
                    <span>{bytesUsedPct}%</span>
                  </div>
                </div>

                <div className="rounded-[14px] border border-hairline bg-surface px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-medium text-ink">已上传件数 / 件数上限</span>
                    <span className="tabular-nums-mono text-ink-muted">
                      {limits.usedFiles} / {limits.maxFiles} 个
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={filesUsedPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="已上传文件件数占比"
                    className="mt-2 h-2 w-full overflow-hidden rounded-full bg-page"
                  >
                    <div
                      className={[
                        'h-full rounded-full transition-[width] duration-300',
                        filesUsedPct >= 90 ? 'bg-postmark' : 'bg-accent',
                      ].join(' ')}
                      style={{ width: `${filesUsedPct}%` }}
                    />
                  </div>
                  <div className="tabular-nums-mono mt-1.5 flex items-center justify-between text-[11.5px] text-ink-muted">
                    <span>还可上传 {limits.remainingFiles} 个文件</span>
                    <span>{filesUsedPct}%</span>
                  </div>
                </div>
              </div>
            )}
          </section>

          <VaultUploader
            mode={isAdmin ? 'admin' : 'user'}
            storageBackend={
              isAdmin ? 'auto' : (grant?.storageBackend ?? status.effectiveBackend)
            }
            allowBackendPicker={isAdmin}
            gdriveReady={status.storage.gdriveReady}
            maxFileBytes={limits?.maxFileBytes}
            remainingBytes={limits?.remainingBytes}
            disabled={fileQuotaFull}
            disabledReason={
              fileQuotaFull
                ? '已达到放行文件数量上限，请先删除不再需要的文件后再上传。'
                : undefined
            }
            onUploaded={(file) => {
              setFeedback(`文件「${file.name}」上传完成，现在可以生成 6 位取件口令分享给他人。`);
              void loadVaultData({ silent: true });
            }}
          />
        </>
      )}

      {/* My Uploaded Files & Shares Section (shown when approved OR when user still has historical files) */}
      {(canUpload || files.length > 0) && (
        <section
          aria-label="我的密匣文件与口令"
          className="rounded-[24px] border border-hairline bg-surface/90 p-5 shadow-md backdrop-blur-md sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-[17.5px] font-medium text-ink">
                我上传的密匣文件 ({files.length})
              </h2>
              {!canUpload && files.length > 0 && (
                <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                  当前上传权限未生效，但你仍可预览、下载、管理或删除历史已上传的文件。
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <search className="relative">
                <label htmlFor={searchInputId} className="sr-only">
                  搜索我的密匣文件
                </label>
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  id={searchInputId}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="搜索文件名 / 后端 / SHA"
                  className="min-h-[34px] w-[200px] rounded-full border border-hairline bg-page pr-7 pl-8 text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none sm:w-[230px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="清空搜索关键词"
                    onClick={() => setSearchQuery('')}
                    className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </search>

              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadVaultData({ silent: true })}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>刷新</span>
              </button>
            </div>
          </div>

          {files.length === 0 ? (
            <div className="mt-4 rounded-[16px] border border-hairline bg-paper px-5 py-6 text-center">
              <p className="m-0 text-[13.5px] text-ink-muted">
                {isAdmin && !user
                  ? '当前以站主密令会话登录，请前往整理台管理全站密匣文件。'
                  : '你还没有上传任何密匣文件，使用上方分片上传器即可开始。'}
              </p>
            </div>
          ) : filteredFiles.length === 0 ? (
            <p className="mt-4 mb-0 text-[13px] text-ink-muted">
              没有匹配「{searchQuery}」的密匣文件。
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {filteredFiles.map((file) => {
                const backend = resolveFileBackend(file);
                const fileShares = sharesByFileId.get(file.id) ?? [];
                const activeShareCount =
                  fileShares.length > 0
                    ? fileShares.filter((s) => isShareActive(s, nowMs)).length
                    : (file.activeShareCount ?? 0);
                const isRenaming = renamingFileId === file.id;
                const isShareOpen = openShareFileId === file.id;
                const issued = issuedByFileId[file.id] ?? null;
                const issuedDirectUrl = issued
                  ? `${origin}/vault?code=${encodeURIComponent(issued.passcode)}`
                  : '';
                const issuedQr = issuedDirectUrl ? qrToSvgPath(issuedDirectUrl) : null;

                return (
                  <article
                    key={file.id}
                    className="rounded-[18px] border border-hairline bg-paper p-4 transition-colors sm:p-5"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={renameDraft}
                              maxLength={200}
                              aria-label="新文件名"
                              autoFocus
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSaveRename(file);
                                } else if (e.key === 'Escape') {
                                  setRenamingFileId(null);
                                }
                              }}
                              className="min-h-[34px] min-w-[180px] flex-1 rounded-[10px] border border-accent bg-page px-3 py-1 text-[13.5px] text-ink focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingRenameId === file.id}
                              onClick={() => void handleSaveRename(file)}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{savingRenameId === file.id ? '保存中…' : '保存'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingFileId(null)}
                              className="inline-flex min-h-[32px] items-center rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="m-0 break-all text-[15px] font-medium text-ink">
                              {file.name}
                            </h3>
                            <button
                              type="button"
                              aria-label={`重命名 ${file.name}`}
                              title="重命名文件"
                              onClick={() => handleStartRename(file)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span
                              className={[
                                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                                backend === 'gdrive'
                                  ? 'bg-accent/15 text-accent'
                                  : 'bg-surface text-ink-muted',
                              ].join(' ')}
                            >
                              {backend === 'gdrive' ? (
                                <Cloud className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <HardDrive className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>{backend === 'gdrive' ? 'GDrive' : 'R2'}</span>
                            </span>
                            <span
                              className={[
                                'tabular-nums-mono rounded-full px-2 py-0.5 text-[11px] font-medium',
                                activeShareCount > 0
                                  ? 'bg-accent/15 text-accent'
                                  : 'bg-surface text-ink-muted',
                              ].join(' ')}
                            >
                              {activeShareCount > 0 ? `${activeShareCount} 个生效口令` : '私密未分享'}
                            </span>
                          </div>
                        )}

                        <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-ink-muted">
                          <span>{formatBytes(file.size)}</span>
                          <span>{formatLocalDateTime(file.createdAt)}</span>
                          <span title={`SHA-256: ${file.sha256}`}>
                            SHA-256 {file.sha256.slice(0, 12)}
                          </span>
                        </div>
                      </div>

                      {/* File Actions */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <a
                          href={`/api/vault/files/${encodeURIComponent(file.id)}/download?inline=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`预览 ${file.name}`}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink no-underline transition-colors hover:bg-surface-hover"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>预览</span>
                        </a>
                        <a
                          href={`/api/vault/files/${encodeURIComponent(file.id)}/download`}
                          download={file.name}
                          aria-label={`下载 ${file.name}`}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-accent no-underline transition-colors hover:bg-surface-hover"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>下载</span>
                        </a>
                        <button
                          type="button"
                          aria-expanded={isShareOpen}
                          onClick={() => handleToggleSharePanel(file.id)}
                          className={[
                            'inline-flex min-h-[34px] items-center gap-1 rounded-full border px-3 text-[12px] font-medium transition-colors',
                            isShareOpen
                              ? 'border-accent bg-cta-bg text-cta-text'
                              : 'border-hairline bg-surface text-ink hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>分享口令</span>
                        </button>

                        {confirmDeleteFileId === file.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deletingFileId === file.id}
                              onClick={() => void handleDeleteFile(file)}
                              className="inline-flex min-h-[34px] items-center rounded-full bg-postmark px-3 text-[12px] font-medium text-cta-text disabled:opacity-50"
                            >
                              {deletingFileId === file.id ? '删除中…' : '确认删除'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteFileId(null)}
                              className="inline-flex min-h-[34px] items-center rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink-muted"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={deletingFileId === file.id}
                            aria-label={`删除 ${file.name}`}
                            onClick={() => setConfirmDeleteFileId(file.id)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-postmark disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>删除</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Inline Share Creation & Management Drawer */}
                    {isShareOpen && (
                      <div className="mt-4 space-y-4 border-t border-hairline pt-4">
                        <form
                          onSubmit={(e) => void handleCreateShare(e, file)}
                          className="rounded-[16px] border border-hairline bg-surface p-4"
                        >
                          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                            <div className="text-[13.5px] font-medium text-ink">
                              生成新的 6 位取件口令
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              {SHARE_DURATION_PRESETS.map((preset) => (
                                <button
                                  key={preset.hours}
                                  type="button"
                                  onClick={() => setShareExpiresHours(String(preset.hours))}
                                  className={[
                                    'tabular-nums-mono min-h-[26px] rounded-full px-2.5 text-[11px] transition-colors',
                                    Number(shareExpiresHours) === preset.hours
                                      ? 'bg-cta-bg font-medium text-cta-text'
                                      : 'bg-paper text-ink-muted hover:text-ink',
                                  ].join(' ')}
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <label className="block text-[12px] text-ink-muted">
                              <span>有效期（小时）</span>
                              <input
                                type="number"
                                min={1}
                                max={8760}
                                value={shareExpiresHours}
                                onChange={(e) => setShareExpiresHours(e.target.value)}
                                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
                              />
                            </label>
                            <label className="block text-[12px] text-ink-muted">
                              <span>可提取次数</span>
                              <input
                                type="number"
                                min={1}
                                max={999}
                                value={shareMaxDownloads}
                                onChange={(e) => setShareMaxDownloads(e.target.value)}
                                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
                              />
                            </label>
                            <label className="block text-[12px] text-ink-muted">
                              <span>自定义 6 位口令（可选）</span>
                              <input
                                type="text"
                                maxLength={6}
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                value={shareCustomPasscode}
                                onChange={(e) => {
                                  setShareCustomPasscode(e.target.value);
                                  if (shareFormError) setShareFormError('');
                                }}
                                placeholder="留空自动生成"
                                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
                              />
                            </label>
                            <label className="block text-[12px] text-ink-muted">
                              <span>取件附言（可选）</span>
                              <input
                                type="text"
                                maxLength={200}
                                value={shareNote}
                                onChange={(e) => setShareNote(e.target.value)}
                                placeholder="给接收方的一句说明"
                                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
                              />
                            </label>
                          </div>

                          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
                            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
                              <input
                                type="checkbox"
                                checked={shareNotifyOnRedeem}
                                onChange={(e) => setShareNotifyOnRedeem(e.target.checked)}
                                className="h-4 w-4 rounded accent-[var(--color-accent)]"
                              />
                              <span>有人提取时发站内通知给我</span>
                            </label>

                            <button
                              type="submit"
                              disabled={creatingShare}
                              className="pill-cta-primary min-h-[38px] px-5 text-[13px] disabled:opacity-50"
                            >
                              {creatingShare ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>{creatingShare ? '生成中…' : '生成口令'}</span>
                            </button>
                          </div>

                          {shareFormError && (
                            <p role="alert" className="mt-2.5 mb-0 text-[12.5px] text-postmark">
                              {shareFormError}
                            </p>
                          )}
                        </form>

                        {/* Newly Issued Claim Slip with QR & One-click Copy */}
                        {issued && issuedQr && (
                          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[16px] border border-accent/35 bg-surface p-4">
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-accent">
                                新生成的取件签条（明文口令仅本次展示）
                              </div>
                              <div className="tabular-nums-mono mt-1 text-[24px] font-medium tracking-[0.14em] text-ink">
                                {issued.passcode}
                              </div>
                              <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                                上限 {issued.share.maxDownloads} 次 · 到期{' '}
                                {formatLocalDateTime(issued.share.expiresAt)}
                              </div>
                              <div className="tabular-nums-mono mt-1 break-all text-[11.5px] text-ink-muted">
                                {issuedDirectUrl}
                              </div>
                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const lines = [
                                      '【文件密匣取件签条】',
                                      `文件：${issued.share.fileName}`,
                                      `6 位取件口令：${issued.passcode}`,
                                      `直达链接：${issuedDirectUrl}`,
                                      `有效次数：${issued.share.maxDownloads} 次 · 到期：${formatLocalDateTime(issued.share.expiresAt)}`,
                                    ];
                                    if (issued.share.note) {
                                      lines.push(`附言：${issued.share.note}`);
                                    }
                                    const ok = await copyTextToClipboard(lines.join('\n'));
                                    if (ok) {
                                      markCopied(`slip:${file.id}`, '已复制取件签条到剪贴板。');
                                    } else {
                                      setErrorMessage('剪贴板复制失败，请手动复制口令与链接。');
                                    }
                                  }}
                                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover"
                                >
                                  {copiedKey === `slip:${file.id}` ? (
                                    <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>
                                    {copiedKey === `slip:${file.id}` ? '已复制签条' : '复制取件签条'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const ok = await copyTextToClipboard(issuedDirectUrl);
                                    if (ok) {
                                      markCopied(`url:${file.id}`, '已复制取件直达链接。');
                                    } else {
                                      setErrorMessage('剪贴板复制失败，请手动复制链接。');
                                    }
                                  }}
                                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] font-medium text-accent hover:bg-surface-hover"
                                >
                                  {copiedKey === `url:${file.id}` ? (
                                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                  <span>
                                    {copiedKey === `url:${file.id}` ? '已复制直链' : '复制直达链接'}
                                  </span>
                                </button>
                              </div>
                            </div>

                            <div className="shrink-0 rounded-[12px] bg-white p-2">
                              <svg
                                viewBox={issuedQr.viewBox}
                                width={88}
                                height={88}
                                role="img"
                                aria-label="密匣取件口令二维码"
                              >
                                <rect
                                  width={issuedQr.dimension}
                                  height={issuedQr.dimension}
                                  fill="#ffffff"
                                />
                                <path d={issuedQr.path} fill="#1f1f1f" />
                              </svg>
                            </div>
                          </div>
                        )}

                        {/* Existing Shares for this File */}
                        <div>
                          <div className="mb-2 text-[12.5px] font-medium text-ink">
                            已创建的口令记录 ({fileShares.length})
                          </div>
                          {fileShares.length === 0 ? (
                            <p className="m-0 text-[12.5px] text-ink-muted">
                              此文件尚未生成过提取口令。
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {fileShares.map((share) => {
                                const active = isShareActive(share, nowMs);
                                const isEditing = editingShareId === share.id && shareEditDraft;
                                const previewExpiryIso =
                                  isEditing && shareEditDraft.extendHours > 0
                                    ? new Date(
                                        Math.max(
                                          Date.now(),
                                          Date.parse(share.expiresAt) || Date.now(),
                                        ) +
                                          shareEditDraft.extendHours * 3600_000,
                                      ).toISOString()
                                    : share.expiresAt;

                                return (
                                  <div
                                    key={share.id}
                                    className="rounded-[14px] border border-hairline bg-surface px-3.5 py-3"
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span
                                            className={[
                                              'rounded-full px-2 py-0.5 text-[11px] font-medium',
                                              active
                                                ? 'bg-accent/15 text-accent'
                                                : share.revokedAt
                                                  ? 'bg-postmark/15 text-postmark'
                                                  : 'bg-paper text-ink-muted',
                                            ].join(' ')}
                                          >
                                            {shareStatusLabel(share, nowMs)}
                                          </span>
                                          <span className="inline-flex items-center gap-1 rounded-full bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
                                            {share.notifyOnRedeem ? (
                                              <>
                                                <Bell
                                                  className="h-3 w-3 text-accent"
                                                  aria-hidden="true"
                                                />
                                                <span>取件通知已开</span>
                                              </>
                                            ) : (
                                              <>
                                                <BellOff className="h-3 w-3" aria-hidden="true" />
                                                <span>无取件通知</span>
                                              </>
                                            )}
                                          </span>
                                        </div>

                                        {share.note && (
                                          <div className="font-editorial-serif mt-1 text-[12.5px] text-postmark">
                                            {share.note}
                                          </div>
                                        )}

                                        <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ink-muted">
                                          <span>
                                            已提取 {share.downloads} / {share.maxDownloads} 次
                                          </span>
                                          <span>到期 {formatLocalDateTime(share.expiresAt)}</span>
                                          <span>创建 {formatLocalDateTime(share.createdAt)}</span>
                                        </div>
                                      </div>

                                      {!share.revokedAt && (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <button
                                            type="button"
                                            aria-expanded={Boolean(isEditing)}
                                            onClick={() =>
                                              isEditing
                                                ? (setEditingShareId(null), setShareEditDraft(null))
                                                : handleStartEditShare(share)
                                            }
                                            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[11.5px] font-medium text-ink hover:bg-surface-hover"
                                          >
                                            <SlidersHorizontal
                                              className="h-3 w-3"
                                              aria-hidden="true"
                                            />
                                            <span>{isEditing ? '收起调整' : '调整'}</span>
                                          </button>

                                          {confirmRevokeShareId === share.id ? (
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                disabled={revokingShareId === share.id}
                                                onClick={() => void handleRevokeShare(share.id)}
                                                className="min-h-[30px] rounded-full bg-postmark px-2.5 text-[11.5px] font-medium text-cta-text disabled:opacity-50"
                                              >
                                                {revokingShareId === share.id ? '撤销中…' : '确认撤销'}
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setConfirmRevokeShareId(null)}
                                                className="min-h-[30px] rounded-full border border-hairline bg-paper px-2 text-[11.5px] text-ink-muted"
                                              >
                                                取消
                                              </button>
                                            </div>
                                          ) : (
                                            <button
                                              type="button"
                                              disabled={revokingShareId === share.id}
                                              onClick={() => setConfirmRevokeShareId(share.id)}
                                              className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[11.5px] font-medium text-postmark hover:bg-surface-hover disabled:opacity-50"
                                            >
                                              撤销
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Inline Share Edit Panel (Extend / Add Downloads / Toggle Notify) */}
                                    {isEditing && shareEditDraft && (
                                      <div className="mt-3 space-y-3 border-t border-hairline pt-3">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="mr-1 text-[11.5px] font-medium text-ink-muted">
                                            延长有效期：
                                          </span>
                                          {EXTEND_PRESETS.map((preset) => (
                                            <button
                                              key={preset.hours}
                                              type="button"
                                              aria-pressed={shareEditDraft.extendHours === preset.hours}
                                              onClick={() =>
                                                setShareEditDraft((prev) =>
                                                  prev
                                                    ? { ...prev, extendHours: preset.hours }
                                                    : prev,
                                                )
                                              }
                                              className={[
                                                'tabular-nums-mono min-h-[28px] rounded-full border px-2.5 text-[11.5px] transition-colors',
                                                shareEditDraft.extendHours === preset.hours
                                                  ? 'border-accent bg-cta-bg font-medium text-cta-text'
                                                  : 'border-hairline bg-paper text-ink-muted hover:text-ink',
                                              ].join(' ')}
                                            >
                                              {preset.label}
                                            </button>
                                          ))}
                                          <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                                            调整后到期：{formatLocalDateTime(previewExpiryIso)}
                                          </span>
                                        </div>

                                        <div className="grid gap-3 sm:grid-cols-2">
                                          <div className="text-[11.5px] text-ink-muted">
                                            <div className="mb-1 flex items-center justify-between gap-2">
                                              <span>次数上限（不低于已用 {share.downloads} 次）</span>
                                              <div className="flex items-center gap-1">
                                                {[1, 5].map((delta) => (
                                                  <button
                                                    key={delta}
                                                    type="button"
                                                    onClick={() =>
                                                      setShareEditDraft((prev) =>
                                                        prev
                                                          ? {
                                                              ...prev,
                                                              maxDownloads: String(
                                                                Math.min(
                                                                  999,
                                                                  Math.max(
                                                                    Math.max(1, share.downloads),
                                                                    (Number(prev.maxDownloads) ||
                                                                      share.maxDownloads) + delta,
                                                                  ),
                                                                ),
                                                              ),
                                                            }
                                                          : prev,
                                                      )
                                                    }
                                                    className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-accent hover:bg-surface-hover"
                                                  >
                                                    +{delta}
                                                  </button>
                                                ))}
                                              </div>
                                            </div>
                                            <input
                                              type="number"
                                              min={Math.max(1, share.downloads)}
                                              max={999}
                                              value={shareEditDraft.maxDownloads}
                                              onChange={(e) =>
                                                setShareEditDraft((prev) =>
                                                  prev
                                                    ? { ...prev, maxDownloads: e.target.value }
                                                    : prev,
                                                )
                                              }
                                              className="tabular-nums-mono block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                                            />
                                          </div>

                                          <label className="block text-[11.5px] text-ink-muted">
                                            <span>附言备注</span>
                                            <input
                                              type="text"
                                              maxLength={200}
                                              value={shareEditDraft.note}
                                              onChange={(e) =>
                                                setShareEditDraft((prev) =>
                                                  prev ? { ...prev, note: e.target.value } : prev,
                                                )
                                              }
                                              placeholder="留空不展示附言"
                                              className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                                            />
                                          </label>
                                        </div>

                                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                                          <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-ink">
                                            <input
                                              type="checkbox"
                                              checked={shareEditDraft.notifyOnRedeem}
                                              onChange={(e) =>
                                                setShareEditDraft((prev) =>
                                                  prev
                                                    ? { ...prev, notifyOnRedeem: e.target.checked }
                                                    : prev,
                                                )
                                              }
                                              className="h-4 w-4 rounded accent-[var(--color-accent)]"
                                            />
                                            <span>有人提取时发站内通知给我</span>
                                          </label>

                                          <div className="flex items-center gap-1.5">
                                            <button
                                              type="button"
                                              disabled={savingShareId === share.id}
                                              onClick={() => void handleSaveShareEdit(share)}
                                              className="min-h-[32px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                                            >
                                              {savingShareId === share.id ? '保存中…' : '保存调整'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setEditingShareId(null);
                                                setShareEditDraft(null);
                                              }}
                                              className="min-h-[32px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:text-ink"
                                            >
                                              取消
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
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
