import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  Cloud,
  Copy,
  Download,
  Eye,
  FileText,
  Inbox,
  KeyRound,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  Share2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { VaultRedeemResult } from '../../../shared/types';
import { detectAppleBrowserAdvice, detectInAppBrowser } from '../../../shared/in-app-browser';
import type { InboxInviteRecord, InboxSubmissionRecord } from '../../../shared/v70-contracts';
import { InAppBrowserGate } from './InAppBrowserGate';
import {
  AppleBrowserRecommendCard,
  TurboDownloadStatus,
  useTurboDownload,
} from './TurboDownloadPanel';
import {
  buildDownloadUrlForRoute,
  resolveBestDownloadRoute,
  type ResolvedAccelRoute,
} from '../../lib/download-accel';
import {
  IOS_OPFS_TURBO_MAX_BYTES,
  resolveTurboDownloadPlan,
} from '../../lib/multi-range-download';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { DarkroomDialog, type DarkroomPhoto } from '../../components/DarkroomDialog';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { createCardPointerHandlers, createMagneticHandlers } from '../../lib/pointer-fx';
import { qrToSvgPath } from '../../lib/qr-svg';
import { useRouter } from '../../lib/router';
import GDriveVaultTab from './GDriveVaultTab';
import { P2PTransferPanel } from './P2PTransferPanel';
import { VaultUserUploadTab } from './VaultUserUploadTab';

type VaultMode = 'redeem' | 'upload' | 'gdrive' | 'p2p' | 'inbox';
const MIB = 1024 * 1024;
const MAX_INBOX_FILES = 20;
const MAX_INBOX_MIB = 80;

const PASSCODE_RE = /^[A-Za-z0-9]{6}$/;
const MAX_INLINE_TEXT_BYTES = 262_144;

const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const SAFE_TEXT_MIMES = new Set(['text/plain', 'text/markdown', 'application/json']);

const SAFE_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
]);

function normalizeMime(mime: string | undefined | null): string {
  return (mime || '').toLowerCase().split(';')[0]?.trim() ?? '';
}

function buildInlineUrl(downloadUrl: string): string {
  return `${downloadUrl}${downloadUrl.includes('?') ? '&' : '?'}inline=1`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

type VaultRedeemSlip = VaultRedeemResult & {
  ticketExpiresAt?: string;
  shareExpiresAt?: string;
};

function formatCountdown(expiresAt: string, nowMs: number): string {
  const diff = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return '本次票据已到期';
  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (days > 0) return `票据剩余有效 ${days} 天 ${hours} 小时`;
  if (hours > 0) return `票据剩余有效 ${hours} 小时 ${mins} 分`;
  return `票据剩余有效 ${mins} 分 ${secs} 秒`;
}

function formatLocalDateTime(iso: string): string {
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

function parseVaultModeFromSearch(search: string): VaultMode {
  const params = new URLSearchParams(search);
  if (params.get('code') || params.get('c')) return 'redeem';
  if (params.get('g')) return 'gdrive';
  const raw = params.get('tab')?.trim();
  if (raw === 'upload' || raw === 'gdrive' || raw === 'p2p' || raw === 'inbox') return raw;
  return 'redeem';
}

export default function VaultPage() {
  const { search, navigate } = useRouter();
  const { user, isAdmin, openAuthDialog } = useAuth();
  const canManageInbox = Boolean(user || isAdmin);
  const navUa = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const navOpts = useMemo(
    () =>
      typeof navigator !== 'undefined'
        ? { platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }
        : undefined,
    [],
  );
  const inAppInfo = useMemo(() => detectInAppBrowser(navUa, navOpts), [navUa, navOpts]);
  const appleAdvice = useMemo(() => detectAppleBrowserAdvice(navUa, navOpts), [navUa, navOpts]);
  const [accelRoute, setAccelRoute] = useState<ResolvedAccelRoute | null>(null);
  const vaultTurbo = useTurboDownload();

  const [vaultMode, setVaultModeState] = useState<VaultMode>(() => parseVaultModeFromSearch(search));

  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [slip, setSlip] = useState<VaultRedeemSlip | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // On-demand route probing: consume 0 bytes until a ticket is actually redeemed,
  // and only measure throughput when the redeemed file is >= 8 MB (and Save-Data is off).
  useEffect(() => {
    if (!slip) return;
    let active = true;
    const isLargeFile = slip.fileSize >= 8 * 1024 * 1024;
    void resolveBestDownloadRoute({ measureThroughput: isLargeFile }).then((route) => {
      if (active) setAccelRoute(route);
    });
    return () => {
      active = false;
    };
  }, [slip?.ticketId, slip?.fileSize]);

  // Owner one-way Inbox management state
  const [inboxInvites, setInboxInvites] = useState<InboxInviteRecord[]>([]);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxStatus, setInboxStatus] = useState('');
  const [inboxError, setInboxError] = useState('');
  const [newInviteTitle, setNewInviteTitle] = useState('');
  const [newInviteMaxFiles, setNewInviteMaxFiles] = useState(10);
  const [newInviteMaxMib, setNewInviteMaxMib] = useState(50);
  const [newInviteTtlHours, setNewInviteTtlHours] = useState(72);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdInviteLinks, setCreatedInviteLinks] = useState<Record<string, string>>({});
  const [copiedInboxLink, setCopiedInboxLink] = useState<string | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);
  const [selectedInviteId, setSelectedInviteId] = useState<string | null>(null);
  const [submissions, setSubmissions] = useState<InboxSubmissionRecord[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [reviewingSubmissionId, setReviewingSubmissionId] = useState<string | null>(null);

  // Safe on-demand inline preview states (never fetched until user explicitly clicks)
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [imagePreviewError, setImagePreviewError] = useState('');
  const [darkroomOpen, setDarkroomOpen] = useState(false);
  const [darkroomReturnEl, setDarkroomReturnEl] = useState<HTMLElement | null>(null);

  const [textPreviewOpen, setTextPreviewOpen] = useState(false);
  const [textLoading, setTextLoading] = useState(false);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState('');
  const [copiedText, setCopiedText] = useState(false);

  const autoRedeemedCodeRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const textPreviewAbortRef = useRef<AbortController | null>(null);

  const resetPreviewState = useCallback(() => {
    textPreviewAbortRef.current?.abort();
    textPreviewAbortRef.current = null;
    setImagePreviewOpen(false);
    setImagePreviewError('');
    setDarkroomOpen(false);
    setTextPreviewOpen(false);
    setTextLoading(false);
    setTextContent(null);
    setTextError('');
    setCopiedText(false);
  }, []);

  useEffect(() => {
    return () => {
      textPreviewAbortRef.current?.abort();
      textPreviewAbortRef.current = null;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!slip) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [slip]);

  const [prefilledFromLink, setPrefilledFromLink] = useState(false);

  const normalizePastedPasscode = (raw: string): string => {
    const trimmed = raw.trim();
    if (PASSCODE_RE.test(trimmed)) return trimmed;
    const match = trimmed.match(/(?:口令|提取码|密码|code)[：:\s]*([A-Za-z0-9-]{6,12})/i);
    if (match?.[1]) {
      const cleaned = match[1].replace(/-/g, '');
      if (PASSCODE_RE.test(cleaned)) return cleaned;
    }
    const compact = trimmed.replace(/[\s-]+/g, '');
    if (PASSCODE_RE.test(compact)) return compact;
    const fallback = trimmed.match(/\b([A-Za-z0-9]{6})\b/);
    return fallback?.[1] ?? trimmed;
  };

  const getSessionRequestId = (passcodeValue: string): string => {
    const key = `lvtushouji:vault-req:${passcodeValue.toLowerCase()}`;
    try {
      const existing = window.sessionStorage.getItem(key);
      if (existing) return existing;
      const created =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(key, created);
      return created;
    } catch {
      return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}`;
    }
  };

  const redeemCode = useCallback(
    async (rawInput: string) => {
      const trimmed = normalizePastedPasscode(rawInput);
      if (trimmed !== rawInput) {
        setCode(trimmed);
      }
      if (!PASSCODE_RE.test(trimmed)) {
        setError('请输入完整的 6 位数字或字母口令。');
        return;
      }

      setSubmitting(true);
      setError('');
      setPrefilledFromLink(false);
      vaultTurbo.reset();
      resetPreviewState();
      try {
        const requestId = getSessionRequestId(trimmed);
        // Use native fetch instead of apiJson so 401 wrong-code never triggers auth retry/double rate-limit charge
        const response = await fetch('/api/vault/redeem', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: trimmed, requestId }),
        });
        const data = (await response.json().catch(() => null)) as
          | (VaultRedeemSlip & { error?: string })
          | null;
        if (!response.ok || !data || !data.ticketId) {
          throw new Error(data?.error || '提取口令无效或已失效');
        }
        setSlip(data);
        setNowMs(Date.now());
      } catch (err) {
        setSlip(null);
        setError(err instanceof Error ? err.message : '提取口令无效或已失效');
      } finally {
        setSubmitting(false);
      }
    },
    [resetPreviewState, vaultTurbo.reset],
  );

  // Prefill from ?code= or ?c= without auto-redeeming (prevents chat link previews & refreshes from burning quota)
  useEffect(() => {
    setVaultModeState(parseVaultModeFromSearch(search));
    const params = new URLSearchParams(search);
    const urlCode = normalizePastedPasscode(params.get('code') || params.get('c') || '');
    if (!PASSCODE_RE.test(urlCode)) return;
    if (autoRedeemedCodeRef.current === urlCode) return;
    autoRedeemedCodeRef.current = urlCode;
    setCode(urlCode);
    setPrefilledFromLink(true);
  }, [search]);

  const setVaultMode = useCallback(
    (nextMode: VaultMode) => {
      if (nextMode === vaultMode) return;
      setVaultModeState(nextMode);
      navigate(nextMode === 'redeem' ? '/vault' : `/vault?tab=${nextMode}`, { replace: true });
    },
    [navigate, vaultMode],
  );

  const loadInboxInvites = useCallback(async () => {
    if (!canManageInbox) {
      setInboxInvites([]);
      return;
    }
    setInboxLoading(true);
    setInboxError('');
    try {
      const res = await apiJson<{ invites?: InboxInviteRecord[] }>('/api/inbox/invites', {
        cache: 'no-store',
      });
      setInboxInvites(Array.isArray(res.invites) ? res.invites : []);
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : '加载单向收件箱邀请列表失败');
    } finally {
      setInboxLoading(false);
    }
  }, [canManageInbox]);

  const loadInviteSubmissions = useCallback(
    async (inviteId: string) => {
      if (!canManageInbox) return;
      setSelectedInviteId(inviteId);
      setLoadingSubmissions(true);
      setInboxError('');
      try {
        const res = await apiJson<{
          invite?: InboxInviteRecord;
          submissions?: InboxSubmissionRecord[];
        }>(`/api/inbox/invites/${encodeURIComponent(inviteId)}/submissions`, {
          cache: 'no-store',
        });
        setSubmissions(Array.isArray(res.submissions) ? res.submissions : []);
        if (res.invite) {
          setInboxInvites((prev) =>
            prev.map((item) => (item.id === res.invite!.id ? res.invite! : item)),
          );
        }
      } catch (err) {
        setInboxError(err instanceof Error ? err.message : '加载待审核投稿列表失败');
      } finally {
        setLoadingSubmissions(false);
      }
    },
    [canManageInbox],
  );

  useEffect(() => {
    if (vaultMode === 'inbox' && canManageInbox) {
      void loadInboxInvites();
    }
  }, [canManageInbox, loadInboxInvites, vaultMode]);

  const handleCreateInboxInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManageInbox || creatingInvite) return;
    setInboxError('');
    setInboxStatus('');
    const title = newInviteTitle.trim();
    if (!title) {
      setInboxError('请填写收件箱标题。');
      return;
    }
    const maxFiles = Math.max(1, Math.min(MAX_INBOX_FILES, Math.trunc(Number(newInviteMaxFiles) || 10)));
    const maxMib = Math.max(1, Math.min(MAX_INBOX_MIB, Number(newInviteMaxMib) || 50));
    const maxBytes = Math.min(MAX_INBOX_MIB * MIB, Math.round(maxMib * MIB));
    const expiresInHours = Math.max(1, Math.min(720, Math.round(Number(newInviteTtlHours) || 72)));

    setCreatingInvite(true);
    try {
      const res = await apiJson<{
        invite: InboxInviteRecord;
        token: string;
        submitUrl: string;
      }>('/api/inbox/invites', {
        method: 'POST',
        json: {
          title,
          maxFiles,
          maxBytes,
          expiresInHours,
        },
      });
      const fullUrl =
        typeof window !== 'undefined'
          ? `${window.location.origin}${res.submitUrl}`
          : res.submitUrl;
      setInboxInvites((prev) => [res.invite, ...prev]);
      setCreatedInviteLinks((prev) => ({ ...prev, [res.invite.id]: fullUrl }));
      setNewInviteTitle('');
      setInboxStatus('已创建单向收件邀请，请立即复制分享链接（明文令牌仅本次展示）。');
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : '创建收件邀请失败');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInboxLink = async (inviteId: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInboxLink(inviteId);
      window.setTimeout(() => {
        setCopiedInboxLink((prev) => (prev === inviteId ? null : prev));
      }, 2000);
      setInboxStatus('已复制收件箱投稿链接。');
    } catch {
      setInboxError('无法写入剪贴板，请手动复制链接。');
    }
  };

  const handleRevokeInboxInvite = async (inviteId: string) => {
    if (revokingInviteId) return;
    setRevokingInviteId(inviteId);
    setInboxError('');
    setInboxStatus('');
    try {
      const res = await apiJson<{ ok: boolean; revokedAt: string }>(
        `/api/inbox/invites/${encodeURIComponent(inviteId)}/revoke`,
        { method: 'POST' },
      );
      setInboxInvites((prev) =>
        prev.map((item) => (item.id === inviteId ? { ...item, revokedAt: res.revokedAt } : item)),
      );
      setInboxStatus('已撤销该收件邀请，外部提交入口已即时失效。');
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : '撤销收件邀请失败');
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleReviewSubmission = async (
    submission: InboxSubmissionRecord,
    decision: 'accept' | 'reject',
  ) => {
    if (reviewingSubmissionId) return;
    setReviewingSubmissionId(submission.id);
    setInboxError('');
    setInboxStatus('');
    try {
      const res = await apiJson<{ ok: boolean; submission: InboxSubmissionRecord }>(
        `/api/inbox/submissions/${encodeURIComponent(submission.id)}/review`,
        {
          method: 'POST',
          json: { decision },
        },
      );
      setSubmissions((prev) =>
        prev.map((item) => (item.id === submission.id ? res.submission : item)),
      );
      setInboxStatus(
        decision === 'accept'
          ? `已验收「${submission.fileName}」并转入个人影像库。`
          : `已拒绝并删除「${submission.fileName}」，存储配额已释放。`,
      );
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : '审核投稿失败');
    } finally {
      setReviewingSubmissionId(null);
    }
  };

  const qrData = useMemo(() => {
    if (!slip) return null;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return qrToSvgPath(`${origin}${slip.downloadUrl}`);
  }, [slip]);

  const ticketExpiry = slip?.ticketExpiresAt || slip?.expiresAt || '';
  const shareExpiry = slip?.shareExpiresAt || '';
  const ticketExpired =
    Boolean(slip) &&
    Number.isFinite(Date.parse(ticketExpiry)) &&
    Date.parse(ticketExpiry) <= nowMs;
  const shareStillValid =
    Boolean(shareExpiry) &&
    Number.isFinite(Date.parse(shareExpiry)) &&
    Date.parse(shareExpiry) > nowMs;

  const mime = normalizeMime(slip?.fileMime);
  const inlineUrl = slip ? buildInlineUrl(slip.downloadUrl) : '';
  const canPreviewImage = Boolean(slip) && SAFE_IMAGE_MIMES.has(mime);
  const canPreviewText =
    Boolean(slip) && SAFE_TEXT_MIMES.has(mime) && (slip?.fileSize ?? Infinity) <= MAX_INLINE_TEXT_BYTES;
  const canPreviewAudio = Boolean(slip) && SAFE_AUDIO_MIMES.has(mime);

  const darkroomPhotos = useMemo<DarkroomPhoto[]>(() => {
    if (!slip || !canPreviewImage) return [];
    return [
      {
        id: slip.ticketId,
        title: slip.fileName,
        caption: slip.note || undefined,
        previewUrl: inlineUrl,
      },
    ];
  }, [canPreviewImage, inlineUrl, slip]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    await redeemCode(code);
  };

  const handleToggleTextPreview = async () => {
    if (!slip || !canPreviewText) return;
    if (textPreviewOpen) {
      textPreviewAbortRef.current?.abort();
      textPreviewAbortRef.current = null;
      setTextPreviewOpen(false);
      return;
    }
    setTextPreviewOpen(true);
    if (textContent !== null || textLoading) return;

    textPreviewAbortRef.current?.abort();
    const controller = new AbortController();
    textPreviewAbortRef.current = controller;
    setTextLoading(true);
    setTextError('');
    try {
      const res = await fetch(inlineUrl, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`无法读取文本内容 (${res.status})`);
      }
      const body = await res.text();
      if (controller.signal.aborted) return;
      setTextContent(body);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setTextError(err instanceof Error ? err.message : '在线阅读加载失败，请直接下载原件。');
    } finally {
      if (textPreviewAbortRef.current === controller) {
        textPreviewAbortRef.current = null;
        setTextLoading(false);
      }
    }
  };

  const handleCopyText = async () => {
    if (textContent === null || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopiedText(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedText(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const cardHandlers = createCardPointerHandlers();
  const magneticHandlers = createMagneticHandlers(4);

  return (
    <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] flex-col items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
      <CelestialFieldBackdrop variant="vault" />

      <div
        className={`relative z-10 w-full transition-[max-width] ${
          vaultMode === 'redeem'
            ? 'max-w-[560px]'
            : vaultMode === 'upload'
              ? 'max-w-[840px]'
              : 'max-w-[780px]'
        }`}
      >
        <div className="text-center">
          <h1 tabIndex={-1} className="display-h1 text-[30px] text-ink sm:text-[38px]">
            文件密匣
          </h1>

          {/* Mode Tabs: Passcode Redeem / WebRTC P2P / Owner One-Way Inbox */}
          <div
            role="tablist"
            aria-label="密匣传输方式"
            className="mt-5 inline-flex flex-wrap items-center justify-center gap-1.5 rounded-full border border-hairline bg-surface/85 p-1 backdrop-blur-md"
          >
            <button
              type="button"
              role="tab"
              aria-selected={vaultMode === 'redeem'}
              onClick={() => setVaultMode('redeem')}
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                vaultMode === 'redeem'
                  ? 'bg-cta-bg text-cta-text'
                  : 'text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>口令提取</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={vaultMode === 'upload'}
              onClick={() => setVaultMode('upload')}
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                vaultMode === 'upload'
                  ? 'bg-cta-bg text-cta-text'
                  : 'text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>上传密匣</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={vaultMode === 'gdrive'}
              onClick={() => setVaultMode('gdrive')}
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                vaultMode === 'gdrive'
                  ? 'bg-cta-bg text-cta-text'
                  : 'text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
              <span>云盘提取</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={vaultMode === 'p2p'}
              onClick={() => setVaultMode('p2p')}
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                vaultMode === 'p2p'
                  ? 'bg-cta-bg text-cta-text'
                  : 'text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>点对点直传</span>
            </button>
            {canManageInbox && (
              <button
                type="button"
                role="tab"
                aria-selected={vaultMode === 'inbox'}
                onClick={() => setVaultMode('inbox')}
                className={[
                  'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-colors',
                  vaultMode === 'inbox'
                    ? 'bg-cta-bg text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                <Inbox className="h-3.5 w-3.5" aria-hidden="true" />
                <span>单向收件箱</span>
              </button>
            )}
          </div>
        </div>

        {/* MODE 1: V5.1 Passcode Extraction (100% preserved) */}
        {vaultMode === 'redeem' &&
          (inAppInfo.blocked ? (
            <InAppBrowserGate info={inAppInfo} passcode={code} mode="redeem" />
          ) : (
            <>
            {/* Centered Gemini-style extraction capsule */}
            <form
              onSubmit={handleSubmit}
              className="mt-7 flex items-center gap-2 rounded-full border border-hairline-strong bg-surface/90 p-1.5 pl-5 shadow-lg backdrop-blur-md transition-colors focus-within:border-accent"
            >
          <input
            type="text"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              if (prefilledFromLink) setPrefilledFromLink(false);
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text');
              const cleaned = normalizePastedPasscode(pasted);
              if (cleaned && cleaned !== pasted && PASSCODE_RE.test(cleaned)) {
                e.preventDefault();
                setCode(cleaned);
                setPrefilledFromLink(false);
              }
            }}
            maxLength={32}
            autoComplete="off"
            spellCheck={false}
            aria-label="输入 6 位提取口令"
            placeholder="输入或粘贴 6 位提取口令"
            className="tabular-nums-mono min-w-0 flex-1 bg-transparent py-2 text-[16px] tracking-[0.14em] text-ink outline-none placeholder:tracking-normal placeholder:text-ink-muted"
          />
          <button
            type="submit"
            disabled={submitting}
            {...magneticHandlers}
            className="pill-cta-primary min-h-[44px] shrink-0 px-6 text-[14.5px] disabled:opacity-50"
          >
            {submitting ? '校验中…' : prefilledFromLink ? '立即提取' : '提取文件'}
          </button>
        </form>

        {prefilledFromLink && !slip && !error && (
          <p
            role="status"
            className="mt-3 text-center text-[13px] text-ink-muted"
          >
            已从分享直链自动填入提取口令，点击「立即提取」确认兑换（避免预览或刷新误耗次数）。
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-[16px] border border-hairline bg-surface/90 px-4 py-3 text-center text-[13.5px] text-postmark backdrop-blur-sm"
          >
            {error}
          </p>
        )}

        {/* Paper-textured claim slip */}
        {slip && (
          <section
            aria-label="密匣文件签条"
            {...cardHandlers}
            className="interactive-card panel-fade-in mt-7 rounded-[24px] border border-hairline bg-paper p-6 shadow-md sm:p-7"
          >
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <h2 className="m-0 break-all text-[18px] font-medium text-ink">
                  {slip.fileName}
                </h2>

                <div className="tabular-nums-mono mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-muted">
                  <span>体积 {formatBytes(slip.fileSize)}</span>
                  <span>剩余可提取 {slip.remainingDownloads} 次</span>
                  <span className={ticketExpired ? 'font-medium text-postmark' : undefined}>
                    {formatCountdown(ticketExpiry, nowMs)}
                  </span>
                </div>

                {shareExpiry && shareExpiry !== ticketExpiry && (
                  <p className="tabular-nums-mono mt-1.5 mb-0 text-[12px] text-ink-muted">
                    分享总有效期至 {formatLocalDateTime(shareExpiry)}（单次提取票据最长有效 24 小时）
                  </p>
                )}

                {ticketExpired && (
                  <div
                    role="status"
                    className="mt-3 rounded-[12px] border border-postmark/30 bg-surface/80 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-postmark"
                  >
                    {shareStillValid && slip.remainingDownloads > 0
                      ? '本次下载票据已过期，原下载链接已失效。如需继续下载，请重新点击上方「提取文件」兑换新票据（将额外消耗 1 次分享剩余提取次数）。'
                      : '本次下载票据已过期，且分享已到期或提取次数已用尽，如需文件请联系分享人重新生成口令。'}
                  </div>
                )}

                {slip.note && (
                  <p className="font-editorial-serif mt-4 mb-0 rounded-[12px] border border-postmark/25 bg-surface/60 px-3.5 py-2.5 text-[14px] text-postmark">
                    {slip.note}
                  </p>
                )}

                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  {(() => {
                    const vaultTurboPlan = resolveTurboDownloadPlan(slip.fileSize);
                    return (
                      <>
                        {vaultTurboPlan && (
                          <button
                            type="button"
                            disabled={Boolean(vaultTurbo.task)}
                            onClick={() =>
                              void vaultTurbo.start({
                                id: slip.ticketId,
                                name: slip.fileName,
                                downloadUrl: buildDownloadUrlForRoute(slip.downloadUrl, accelRoute),
                                fallbackUrl: slip.downloadUrl,
                                sizeBytes: slip.fileSize,
                                mimeType: slip.fileMime,
                              })
                            }
                            title={
                              vaultTurboPlan.requiresSavePicker
                                ? `先弹出保存位置，点「保存」即启动 ${vaultTurboPlan.concurrency} 线程直写加速`
                                : `${vaultTurboPlan.concurrency} 线程${vaultTurboPlan.usesOpfs ? ' OPFS 闪存沙盒' : ''}加速下载（无需选目录）`
                            }
                            className="pill-cta-primary disabled:opacity-50"
                          >
                            <Zap className="h-4 w-4" aria-hidden="true" />
                            <span>
                              {vaultTurbo.task?.id === slip.ticketId
                                ? '极速下载中…'
                                : `${vaultTurboPlan.concurrency} 线程极速下载`}
                            </span>
                          </button>
                        )}
                        <a
                          href={buildDownloadUrlForRoute(slip.downloadUrl, accelRoute)}
                          download={slip.fileName}
                          {...magneticHandlers}
                          className={vaultTurboPlan ? 'pill-cta-secondary' : 'pill-cta-primary'}
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          <span>下载原件</span>
                        </a>
                      </>
                    );
                  })()}

                  {canPreviewImage && (
                    <button
                      type="button"
                      onClick={() => {
                        setImagePreviewError('');
                        setImagePreviewOpen((prev) => !prev);
                      }}
                      aria-expanded={imagePreviewOpen}
                      className="pill-cta-secondary min-h-[44px] px-4 text-[13.5px]"
                    >
                      <Eye className="h-4 w-4" aria-hidden="true" />
                      <span>{imagePreviewOpen ? '收起预览' : '预览图片'}</span>
                    </button>
                  )}

                  {canPreviewText && (
                    <button
                      type="button"
                      onClick={() => {
                        void handleToggleTextPreview();
                      }}
                      aria-expanded={textPreviewOpen}
                      className="pill-cta-secondary min-h-[44px] px-4 text-[13.5px]"
                    >
                      <FileText className="h-4 w-4" aria-hidden="true" />
                      <span>{textPreviewOpen ? '收起阅读' : '在线阅读'}</span>
                    </button>
                  )}
                </div>

                {inAppInfo.isIos && (
                  <p className="mt-3 mb-0 text-[11.5px] leading-relaxed text-ink-muted">
                    苹果 Safari 提示：≤ 1 GB 文件支持 OPFS 极速下载（低内存 4 线程直写，完成后轻点 1 下瞬间存「文件」或「相册」）；超过 1 GB 请点「下载原件」，或用 Alook / 夸克 / Mac Chrome 加速下载。
                  </p>
                )}
              </div>

              {qrData && (
                <div className="shrink-0 self-center rounded-[14px] bg-white p-2.5 sm:self-start">
                  <svg
                    viewBox={qrData.viewBox}
                    width={96}
                    height={96}
                    role="img"
                    aria-label="密匣分享二维码"
                    className="block h-24 w-24 text-[#1f1f1f]"
                  >
                    <rect width={qrData.dimension} height={qrData.dimension} fill="#ffffff" />
                    <path d={qrData.path} fill="#1f1f1f" />
                  </svg>
                </div>
              )}
            </div>

            <AppleBrowserRecommendCard
              advice={appleAdvice}
              hasLargeFiles={slip.fileSize > IOS_OPFS_TURBO_MAX_BYTES}
            />

            <TurboDownloadStatus
              task={vaultTurbo.task}
              readyBlob={vaultTurbo.readyBlob}
              notice={vaultTurbo.notice}
              onCancel={vaultTurbo.cancel}
              onClearReadyBlob={vaultTurbo.clearReadyBlob}
              onClearNotice={vaultTurbo.clearNotice}
            />

            {/* Safe inline image preview (on-demand) */}
            {canPreviewImage && imagePreviewOpen && (
              <div className="mt-5 rounded-[16px] border border-hairline bg-surface/75 p-3.5">
                {imagePreviewError ? (
                  <p role="alert" className="m-0 text-[13px] text-postmark">
                    {imagePreviewError}
                  </p>
                ) : (
                  <div className="flex flex-col items-center gap-2.5">
                    <button
                      type="button"
                      onClick={(event) => {
                        setDarkroomReturnEl(event.currentTarget);
                        setDarkroomOpen(true);
                      }}
                      aria-label="在暗房查看大图"
                      className="flex max-w-full justify-center overflow-hidden rounded-[12px] bg-paper p-1.5 transition-opacity hover:opacity-95"
                    >
                      <img
                        src={inlineUrl}
                        alt={slip.fileName}
                        onError={() => setImagePreviewError('图片预览暂时不可用，请直接下载原件。')}
                        className="block h-auto max-h-[300px] w-auto max-w-full rounded-[8px]"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        setDarkroomReturnEl(event.currentTarget);
                        setDarkroomOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-page/70 px-3 py-1 text-[12px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                    >
                      <Maximize2 className="h-3 w-3" aria-hidden="true" />
                      <span>暗房查看大图</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Safe inline text reader (on-demand, <= 256 KiB) */}
            {canPreviewText && textPreviewOpen && (
              <div className="mt-5 rounded-[16px] border border-hairline bg-surface/80 p-4">
                <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-hairline pb-2">
                  <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    {mime} · {formatBytes(slip.fileSize)}
                  </span>
                  {textContent !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyText();
                      }}
                      className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page/70 px-3 text-[12px] text-ink transition-colors hover:bg-surface-hover"
                    >
                      {copiedText ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>复制内容</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {textLoading ? (
                  <p className="m-0 py-4 text-[13px] text-ink-muted">正在读取文本内容……</p>
                ) : textError ? (
                  <p role="alert" className="m-0 text-[13px] text-postmark">
                    {textError}
                  </p>
                ) : (
                  <pre className="tabular-nums-mono m-0 max-h-[320px] overflow-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink">
                    {textContent ?? ''}
                  </pre>
                )}
              </div>
            )}

            {/* Safe inline audio player (preload="none" so zero fetch on redeem) */}
            {canPreviewAudio && (
              <div className="mt-5 rounded-[16px] border border-hairline bg-surface/75 p-3.5">
                <div className="mb-2 text-[12px] text-ink-muted">在线试听</div>
                <audio
                  controls
                  preload="none"
                  src={inlineUrl}
                  aria-label={`试听 ${slip.fileName}`}
                  className="block w-full"
                />
              </div>
            )}
          </section>
        )}
            </>
          ))}

        {/* MODE 1.2: Controlled User Upload & Personal Vault */}
        {vaultMode === 'upload' && (
          <div className="panel-fade-in mt-6">
            <VaultUserUploadTab />
          </div>
        )}

        {/* MODE 1.5: Least-Privilege Google Drive Controlled Share */}
        {vaultMode === 'gdrive' && (
          <div className="panel-fade-in">
            <GDriveVaultTab initialCode={new URLSearchParams(search).get('g') ?? ''} />
          </div>
        )}

        {/* MODE 2: WebRTC P2P Direct Transfer (Track B) */}
        {vaultMode === 'p2p' && (
          <div className="panel-fade-in mt-6">
            <P2PTransferPanel
              currentUserId={user?.id}
              onSwitchToVault={() => setVaultMode('redeem')}
            />
          </div>
        )}

        {/* MODE 3: Owner One-Way Inbox Management */}
        {vaultMode === 'inbox' && (
          <div className="panel-fade-in mt-6 space-y-5">
            {!canManageInbox ? (
              <section className="rounded-[22px] border border-hairline bg-surface/90 p-6 text-center backdrop-blur-md">
                <h2 className="m-0 text-[17px] font-medium text-ink">登录后管理单向收件箱</h2>
                <p className="mt-2 mb-0 text-[13.5px] text-ink-muted">
                  创建受限配额的外部投稿链接，提交者互不可见，所有文件须经你验收后才进入库中。
                </p>
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => openAuthDialog({ tab: 'login', reason: '登录后管理你的单向收件箱' })}
                    className="pill-cta-primary"
                  >
                    登录账号
                  </button>
                </div>
              </section>
            ) : (
              <>
                {inboxStatus && (
                  <p
                    role="status"
                    className="m-0 rounded-[14px] border border-accent/35 bg-surface/90 px-4 py-2.5 text-[13px] text-ink backdrop-blur-sm"
                  >
                    {inboxStatus}
                  </p>
                )}
                {inboxError && (
                  <p
                    role="alert"
                    className="m-0 rounded-[14px] border border-postmark/35 bg-surface/90 px-4 py-2.5 text-[13px] text-postmark backdrop-blur-sm"
                  >
                    {inboxError}
                  </p>
                )}

                {/* Create Inbox Invite Form */}
                <section
                  aria-label="创建单向收件邀请"
                  className="rounded-[22px] border border-hairline bg-surface/90 p-5 shadow-md backdrop-blur-md sm:p-6"
                >
                  <h2 className="m-0 flex items-center gap-2 text-[17px] font-medium text-ink">
                    <Inbox className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                    <span>新建单向收件邀请</span>
                  </h2>
                  <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                    单次邀请最多接收 {MAX_INBOX_FILES} 个文件、总容量上限 {MAX_INBOX_MIB} MiB；投稿者在审核前不可见他人文件，待审文件不会进入公开库。
                  </p>

                  <form
                    onSubmit={(e) => void handleCreateInboxInvite(e)}
                    className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
                  >
                    <label className="block text-[12px] text-ink-muted sm:col-span-2 lg:col-span-4">
                      <span className="font-medium text-ink">收件箱标题（1–80 字）</span>
                      <input
                        type="text"
                        required
                        maxLength={80}
                        value={newInviteTitle}
                        onChange={(e) => setNewInviteTitle(e.target.value)}
                        placeholder="例如：川西同行合影收集"
                        className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink focus:border-accent focus:outline-none"
                      />
                    </label>
                    <label className="block text-[12px] text-ink-muted">
                      <span>文件数量上限（1–20）</span>
                      <input
                        type="number"
                        min={1}
                        max={MAX_INBOX_FILES}
                        value={newInviteMaxFiles}
                        onChange={(e) => setNewInviteMaxFiles(Number(e.target.value))}
                        className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink"
                      />
                    </label>
                    <label className="block text-[12px] text-ink-muted">
                      <span>总容量上限（MiB，≤ 80）</span>
                      <input
                        type="number"
                        min={1}
                        max={MAX_INBOX_MIB}
                        value={newInviteMaxMib}
                        onChange={(e) => setNewInviteMaxMib(Number(e.target.value))}
                        className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink"
                      />
                    </label>
                    <label className="block text-[12px] text-ink-muted">
                      <span>有效时长（小时，1–720）</span>
                      <input
                        type="number"
                        min={1}
                        max={720}
                        value={newInviteTtlHours}
                        onChange={(e) => setNewInviteTtlHours(Number(e.target.value))}
                        className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13.5px] text-ink"
                      />
                    </label>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={creatingInvite}
                        className="pill-cta-primary min-h-[40px] w-full justify-center text-[13px] disabled:opacity-50"
                      >
                        {creatingInvite ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>{creatingInvite ? '生成中…' : '创建收件链接'}</span>
                      </button>
                    </div>
                  </form>
                </section>

                {/* Invites List & Submissions Review */}
                <section
                  aria-label="收件邀请与审核列表"
                  className="rounded-[22px] border border-hairline bg-surface/90 p-5 shadow-md backdrop-blur-md sm:p-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="m-0 text-[17px] font-medium text-ink">
                      我的收件邀请 ({inboxInvites.length})
                    </h2>
                    <button
                      type="button"
                      disabled={inboxLoading}
                      onClick={() => void loadInboxInvites()}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${inboxLoading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>刷新</span>
                    </button>
                  </div>

                  {inboxLoading && inboxInvites.length === 0 ? (
                    <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载收件邀请列表……</p>
                  ) : inboxInvites.length === 0 ? (
                    <p className="mt-4 mb-0 text-[13px] text-ink-muted">
                      还没有创建任何单向收件邀请。
                    </p>
                  ) : (
                    <div className="mt-4 space-y-3">
                      {inboxInvites.map((inv) => {
                        const isRevoked = Boolean(inv.revokedAt);
                        const isExpired =
                          !isRevoked &&
                          Number.isFinite(Date.parse(inv.expiresAt)) &&
                          Date.parse(inv.expiresAt) <= Date.now();
                        const active = !isRevoked && !isExpired;
                        const shareLink = createdInviteLinks[inv.id];
                        const isSelected = selectedInviteId === inv.id;

                        return (
                          <div
                            key={inv.id}
                            className="rounded-[16px] border border-hairline bg-paper p-4"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-[14.5px] font-medium text-ink">
                                    {inv.title}
                                  </span>
                                  <span
                                    className={[
                                      'rounded-full px-2 py-0.5 text-[11px] font-medium',
                                      active
                                        ? 'bg-accent/15 text-accent'
                                        : 'bg-surface text-ink-muted',
                                    ].join(' ')}
                                  >
                                    {isRevoked ? '已撤销' : isExpired ? '已过期' : '接收中'}
                                  </span>
                                </div>
                                <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
                                  <span>
                                    文件 {inv.usedFiles} / {inv.maxFiles}
                                  </span>
                                  <span>
                                    容量 {formatBytes(inv.usedBytes)} / {formatBytes(inv.maxBytes)}
                                  </span>
                                  <span>到期 {formatLocalDateTime(inv.expiresAt)}</span>
                                </div>

                                {shareLink && (
                                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[10px] border border-accent/35 bg-surface px-3 py-2">
                                    <code className="tabular-nums-mono min-w-0 flex-1 truncate text-[12px] text-ink">
                                      {shareLink}
                                    </code>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyInboxLink(inv.id, shareLink)}
                                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-cta-bg px-3 py-1 text-[11.5px] font-medium text-cta-text"
                                    >
                                      {copiedInboxLink === inv.id ? (
                                        <>
                                          <Check className="h-3 w-3" aria-hidden="true" />
                                          <span>已复制</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" aria-hidden="true" />
                                          <span>复制 /inbox 链接</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void loadInviteSubmissions(inv.id)}
                                  className={[
                                    'inline-flex min-h-[32px] items-center gap-1 rounded-full border px-3 text-[12px] transition-colors',
                                    isSelected
                                      ? 'border-accent bg-surface text-accent'
                                      : 'border-hairline bg-surface text-ink hover:bg-surface-hover',
                                  ].join(' ')}
                                >
                                  <span>审核投稿</span>
                                </button>
                                {active && (
                                  <button
                                    type="button"
                                    disabled={revokingInviteId === inv.id}
                                    onClick={() => void handleRevokeInboxInvite(inv.id)}
                                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                                  >
                                    <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>{revokingInviteId === inv.id ? '撤销中…' : '撤销'}</span>
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Expanded Submissions Review Drawer for Selected Invite */}
                            {isSelected && (
                              <div className="mt-3.5 border-t border-hairline pt-3.5">
                                <div className="mb-2 flex items-center justify-between text-[12.5px]">
                                  <span className="font-medium text-ink">
                                    投稿审核队列 ({submissions.length})
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedInviteId(null)}
                                    aria-label="收起投稿队列"
                                    className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface text-ink-muted hover:text-ink"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>

                                {loadingSubmissions ? (
                                  <p className="m-0 text-[12.5px] text-ink-muted">正在加载投稿……</p>
                                ) : submissions.length === 0 ? (
                                  <p className="m-0 text-[12.5px] text-ink-muted">
                                    该收件邀请尚未收到任何投稿文件。
                                  </p>
                                ) : (
                                  <div className="space-y-2">
                                    {submissions.map((sub) => {
                                      const busy = reviewingSubmissionId === sub.id;
                                      return (
                                        <div
                                          key={sub.id}
                                          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border border-hairline bg-surface px-3 py-2.5"
                                        >
                                          <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="truncate text-[13px] font-medium text-ink">
                                                {sub.fileName}
                                              </span>
                                              <span
                                                className={[
                                                  'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                                                  sub.state === 'pending'
                                                    ? 'bg-accent/15 text-accent'
                                                    : sub.state === 'accepted'
                                                      ? 'bg-paper text-ink'
                                                      : 'bg-postmark/15 text-postmark',
                                                ].join(' ')}
                                              >
                                                {sub.state === 'pending'
                                                  ? '待审核'
                                                  : sub.state === 'accepted'
                                                    ? '已入库'
                                                    : '已拒绝'}
                                              </span>
                                            </div>
                                            <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-x-3 text-[11px] text-ink-muted">
                                              <span>投稿人：{sub.submitterLabel || '访客'}</span>
                                              <span>{formatBytes(sub.byteSize)}</span>
                                              <span>{sub.mime}</span>
                                              {sub.sha256 && <span>SHA {sub.sha256.slice(0, 10)}</span>}
                                            </div>
                                          </div>

                                          {sub.state === 'pending' && (
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                  void handleReviewSubmission(sub, 'accept')
                                                }
                                                className="min-h-[30px] rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text disabled:opacity-50"
                                              >
                                                接收并入库
                                              </button>
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                  void handleReviewSubmission(sub, 'reject')
                                                }
                                                className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                                              >
                                                拒绝删除
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </div>

      <DarkroomDialog
        photos={darkroomPhotos}
        activeIndex={darkroomOpen ? 0 : null}
        onChangeIndex={() => {}}
        onClose={() => setDarkroomOpen(false)}
        returnFocusEl={darkroomReturnEl}
      />
    </div>
  );
}
