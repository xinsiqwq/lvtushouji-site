import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudUpload,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileJson,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  VaultGDriveWriteModeSetting,
  VaultSecretFieldStatus,
  VaultSecretsCloudflareSyncResult,
  VaultSecretsDeleteResponse,
  VaultSecretsOAuthExchangePayload,
  VaultSecretsOAuthExchangeResponse,
  VaultSecretsSavePayload,
  VaultSecretsSaveResponse,
  VaultSecretsStatusResponse,
  VaultSecretSource,
  VaultStorageTestResult,
} from '../../../shared/vault-upload-types';
import { apiJson } from '../../lib/api';
import { useLatestRequest } from '../../lib/use-async-guards';

export type VaultSecretsWizardProps = {
  onSaved?: () => Promise<void> | void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type WizardTab = 'quick' | 'oauth' | 'sync';
type RedirectUriPreset = 'playground' | 'custom';

interface ParsedClientJsonPreview {
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
  kind: 'installed' | 'web' | 'flat';
}

const DEFAULT_PLAYGROUND_URI = 'https://developers.google.com/oauthplayground';
const DEFAULT_LOOPBACK_URI = 'http://127.0.0.1:43123/callback';
const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const MAX_JSON_FILE_BYTES = 65_536;

const CLI_DEV_VARS_CMD = 'node scripts/setup-gdrive-secrets.mjs --dev-vars';
const CLI_PROD_CMD =
  'node scripts/setup-gdrive-secrets.mjs --prod --config wrangler.production.jsonc';
const POWERSHELL_BULK_TEMPLATE = `@{
  GDRIVE_OAUTH_CLIENT_ID     = "<YOUR_OAUTH_CLIENT_ID>"
  GDRIVE_OAUTH_CLIENT_SECRET = "<YOUR_OAUTH_CLIENT_SECRET>"
  GDRIVE_OAUTH_REFRESH_TOKEN = "<YOUR_OAUTH_REFRESH_TOKEN>"
  GDRIVE_UPLOAD_FOLDER_ID    = "<YOUR_GDRIVE_FOLDER_ID>"
  GDRIVE_WRITE_MODE          = "oauth2"
} | ConvertTo-Json | npx wrangler secret bulk -c wrangler.production.jsonc`;

function maskPreview(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.length >= 12) return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
  if (trimmed.length >= 4) return `***${trimmed.slice(-2)}`;
  return '***';
}

function parseClientJsonLocally(
  rawText: string,
): { ok: true; data: ParsedClientJsonPreview } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'JSON 内容为空。' };
  }
  if (trimmed.length > MAX_JSON_FILE_BYTES) {
    return { ok: false, error: 'JSON 文件过大（上限 64 KiB）。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: 'JSON 解析失败，请确认内容来自 Google Cloud 下载的完整 client_secret_*.json。',
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'JSON 顶层结构必须为对象。' };
  }
  const root = parsed as Record<string, unknown>;
  if (
    root.type === 'service_account' ||
    (typeof root.private_key === 'string' &&
      typeof root.client_email === 'string' &&
      !root.installed &&
      !root.web &&
      !root.client_secret)
  ) {
    return {
      ok: false,
      error:
        '检测到这是服务账号（Service Account）密钥 JSON。个人谷歌云盘写入需要创建「OAuth 2.0 客户端 ID」并下载包含 installed 或 web 字段的 JSON。',
    };
  }

  let kind: 'installed' | 'web' | 'flat' = 'flat';
  let section: Record<string, unknown> = root;
  if (root.installed && typeof root.installed === 'object' && !Array.isArray(root.installed)) {
    kind = 'installed';
    section = root.installed as Record<string, unknown>;
  } else if (root.web && typeof root.web === 'object' && !Array.isArray(root.web)) {
    kind = 'web';
    section = root.web as Record<string, unknown>;
  }

  const clientId = String(section.client_id ?? section.clientId ?? '').trim();
  const clientSecret = String(section.client_secret ?? section.clientSecret ?? '').trim();
  if (!clientId || !clientSecret) {
    return {
      ok: false,
      error: 'JSON 中缺少有效的 client_id 或 client_secret 字段。',
    };
  }

  const rawUris = Array.isArray(section.redirect_uris)
    ? section.redirect_uris
    : Array.isArray(section.redirectUris)
      ? section.redirectUris
      : [];
  const redirectUris = rawUris
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());

  return {
    ok: true,
    data: {
      clientId,
      clientSecret,
      redirectUris,
      kind,
    },
  };
}

function readFileTextCompat(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('读取本地 JSON 文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall back to execCommand */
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

function sourceBadgeMeta(source: VaultSecretSource): {
  label: string;
  toneClass: string;
} {
  if (source === 'online_encrypted') {
    return {
      label: '在线加密',
      toneClass: 'border-accent/35 bg-accent/10 text-accent',
    };
  }
  if (source === 'worker_secret') {
    return {
      label: 'Worker Secret',
      toneClass: 'border-hairline-strong bg-surface text-ink',
    };
  }
  return {
    label: '未配置',
    toneClass: 'border-hairline bg-surface/60 text-ink-muted',
  };
}

function formatWriteModeDisplay(masked: string): string {
  if (masked === 'auto') return 'auto（自动）';
  if (masked === 'oauth2') return 'oauth2（个人盘）';
  if (masked === 'service_account') return 'service_account';
  return masked || '—';
}

function hasCloudflarePermissionHint(cfSync: VaultSecretsCloudflareSyncResult | null): boolean {
  if (!cfSync || cfSync.ok) return false;
  const hay = [cfSync.summary, ...cfSync.results.map((r) => r.error ?? '')].join(' ');
  return /403|401|权限|Workers Scripts/i.test(hay);
}

export function VaultSecretsWizard({ onSaved, onStatus, onError }: VaultSecretsWizardProps) {
  const [status, setStatus] = useState<VaultSecretsStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [activeTab, setActiveTab] = useState<WizardTab>('quick');

  // Shared credentials inputs across Tab 1 & Tab 2
  const [clientSecretJson, setClientSecretJson] = useState('');
  const [jsonFileName, setJsonFileName] = useState('');
  const [jsonParseError, setJsonParseError] = useState('');
  const [jsonExpanded, setJsonExpanded] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [refreshTokenInput, setRefreshTokenInput] = useState('');
  const [uploadFolderIdInput, setUploadFolderIdInput] = useState('');
  const [writeModeInput, setWriteModeInput] = useState<'' | VaultGDriveWriteModeSetting>('');

  const [showClientSecret, setShowClientSecret] = useState(false);
  const [showRefreshToken, setShowRefreshToken] = useState(false);

  // Remember last known unmasked clientId (public identifier) so jumping Tab 1 -> Tab 2 stays seamless
  const [lastKnownClientId, setLastKnownClientId] = useState('');

  // Tab 1 options & actions
  const [autoTestOnSave, setAutoTestOnSave] = useState(true);
  const [syncToCfOnSave, setSyncToCfOnSave] = useState(false);
  const [savingSecrets, setSavingSecrets] = useState(false);
  const [confirmClearStep, setConfirmClearStep] = useState(false);
  const [clearingSecrets, setClearingSecrets] = useState(false);

  // Tab 2 OAuth guided exchange state
  const [redirectPreset, setRedirectPreset] = useState<RedirectUriPreset>('playground');
  const [customRedirectUri, setCustomRedirectUri] = useState(DEFAULT_LOOPBACK_URI);
  const [oauthCodeInput, setOauthCodeInput] = useState('');
  const [oauthAutoTest, setOauthAutoTest] = useState(true);
  const [exchangingCode, setExchangingCode] = useState(false);

  // Tab 3 Cloudflare sync state
  const [syncingCf, setSyncingCf] = useState(false);

  // Shared inline results
  const [latestTestResult, setLatestTestResult] = useState<VaultStorageTestResult | null>(null);
  const [latestCfSync, setLatestCfSync] = useState<VaultSecretsCloudflareSyncResult | null>(null);

  // Clipboard feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fileInputTab1Ref = useRef<HTMLInputElement | null>(null);
  const fileInputTab2Ref = useRef<HTMLInputElement | null>(null);

  const loadStatusGuard = useLatestRequest();
  const loadStatus = useCallback(async () => {
    const isCurrent = loadStatusGuard();
    setLoadingStatus(true);
    try {
      const res = await apiJson<VaultSecretsStatusResponse>('/api/admin/vault/secrets', {
        cache: 'no-store',
      });
      if (!isCurrent()) return;
      setStatus(res);
      if (res.oauthRedirectUris?.loopbackExample) {
        setCustomRedirectUri((prev) =>
          prev === DEFAULT_LOOPBACK_URI ? res.oauthRedirectUris.loopbackExample : prev,
        );
      }
    } catch (err) {
      if (!isCurrent()) return;
      onError(err instanceof Error ? err.message : '读取谷歌云盘 Secrets 配置状态失败');
    } finally {
      if (isCurrent()) setLoadingStatus(false);
    }
  }, [loadStatusGuard, onError]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const parsedJsonPreview = useMemo<ParsedClientJsonPreview | null>(() => {
    if (!clientSecretJson.trim()) return null;
    const res = parseClientJsonLocally(clientSecretJson);
    return res.ok ? res.data : null;
  }, [clientSecretJson]);

  const handleCopyWithFeedback = async (key: string, text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onStatus(`已复制${label}到剪贴板。`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } else {
      onError('剪贴板复制失败，请手动选中复制。');
    }
  };

  const applyClientJsonText = (rawText: string, sourceFileName = '') => {
    setClientSecretJson(rawText);
    setJsonFileName(sourceFileName);
    if (!rawText.trim()) {
      setJsonParseError('');
      return;
    }
    const parsed = parseClientJsonLocally(rawText);
    if (!parsed.ok) {
      setJsonParseError(parsed.error);
      onError(parsed.error);
      return;
    }
    setJsonParseError('');
    setClientIdInput(parsed.data.clientId);
    setClientSecretInput(parsed.data.clientSecret);
    setLastKnownClientId(parsed.data.clientId);
    onError('');
    onStatus(
      `已解析 OAuth 客户端 JSON（${parsed.data.kind}）：Client ID ${maskPreview(parsed.data.clientId)}，已自动填入凭据表单。`,
    );
  };

  const handleJsonFileSelected = async (file: File | null) => {
    if (!file) return;
    if (file.size > MAX_JSON_FILE_BYTES) {
      const msg = '所选 JSON 文件超过 64 KiB 上限，请确认选择的是 Google OAuth client_secret_*.json。';
      setJsonParseError(msg);
      onError(msg);
      return;
    }
    try {
      const content = await readFileTextCompat(file);
      applyClientJsonText(content, file.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取 JSON 文件失败';
      setJsonParseError(msg);
      onError(msg);
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = '';
    void handleJsonFileSelected(file);
  };

  const handleDropZoneDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    void handleJsonFileSelected(file);
  };

  const handleClearImportedJson = () => {
    setClientSecretJson('');
    setJsonFileName('');
    setJsonParseError('');
  };

  // --- Tab 1: Save Secrets (PUT /api/admin/vault/secrets) ---
  const handleSaveSecrets = async (event: FormEvent) => {
    event.preventDefault();
    onError('');

    if (clientSecretJson.trim()) {
      const check = parseClientJsonLocally(clientSecretJson);
      if (!check.ok) {
        setJsonParseError(check.error);
        onError(check.error);
        return;
      }
    }

    const payload: VaultSecretsSavePayload = {
      autoTest: autoTestOnSave,
    };

    const trimmedClientId = clientIdInput.trim();
    const trimmedClientSecret = clientSecretInput.trim();
    const trimmedRefreshToken = refreshTokenInput.trim();
    const trimmedJson = clientSecretJson.trim();
    const trimmedFolder = uploadFolderIdInput.trim();

    if (trimmedJson) payload.clientSecretJson = trimmedJson;
    if (trimmedClientId) payload.clientId = trimmedClientId;
    if (trimmedClientSecret) payload.clientSecret = trimmedClientSecret;
    if (trimmedRefreshToken) payload.refreshToken = trimmedRefreshToken;
    if (trimmedFolder) payload.uploadFolderId = trimmedFolder;
    if (writeModeInput) payload.writeMode = writeModeInput;
    if (status?.cfDirectSyncAvailable && syncToCfOnSave) {
      payload.syncToCloudflare = true;
    }

    const hasFieldChange = Boolean(
      payload.clientSecretJson ||
        payload.clientId ||
        payload.clientSecret ||
        payload.refreshToken ||
        payload.uploadFolderId ||
        payload.writeMode,
    );

    if (!hasFieldChange && !payload.syncToCloudflare) {
      onError('请至少导入 JSON 或填写一项需要保存的凭据、上传目录或写入模式。');
      return;
    }

    setSavingSecrets(true);
    try {
      const rememberedClientId = trimmedClientId || parsedJsonPreview?.clientId || '';
      const res = await apiJson<VaultSecretsSaveResponse>('/api/admin/vault/secrets', {
        method: 'PUT',
        json: payload,
      });

      setStatus(res.status);
      if (res.testResult) setLatestTestResult(res.testResult);
      if (res.cfSync) setLatestCfSync(res.cfSync);

      if (rememberedClientId) {
        setLastKnownClientId(rememberedClientId);
      }

      // Clear transient form inputs after encrypted persistence
      setClientIdInput('');
      setClientSecretInput('');
      setRefreshTokenInput('');
      setClientSecretJson('');
      setJsonFileName('');
      setJsonParseError('');
      setUploadFolderIdInput('');
      setWriteModeInput('');
      setConfirmClearStep(false);

      await Promise.all([loadStatus(), onSaved ? Promise.resolve(onSaved()) : Promise.resolve()]);

      const parts = ['已加密保存谷歌云盘凭据并立即生效'];
      if (res.testResult) {
        parts.push(res.testResult.ok ? '写入自检通过' : `自检提示：${res.testResult.summary}`);
      }
      if (res.cfSync) {
        parts.push(res.cfSync.ok ? 'Cloudflare Worker Secrets 已同步' : 'Cloudflare 同步存在告警');
      }
      onStatus(`${parts.join('；')}。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加密保存谷歌云盘凭据失败');
    } finally {
      setSavingSecrets(false);
    }
  };

  // --- Tab 1: Clear Online Encrypted Secrets (DELETE /api/admin/vault/secrets) ---
  const handleDeleteOnlineSecrets = async () => {
    setClearingSecrets(true);
    onError('');
    try {
      const res = await apiJson<VaultSecretsDeleteResponse>('/api/admin/vault/secrets', {
        method: 'DELETE',
      });
      setStatus(res.status);
      setConfirmClearStep(false);
      setLatestTestResult(null);
      setLastKnownClientId('');
      await Promise.all([loadStatus(), onSaved ? Promise.resolve(onSaved()) : Promise.resolve()]);
      onStatus(
        res.status.gdriveReady
          ? '已清除在线加密凭证，当前已回退至 Worker Secret 配置。'
          : '已清除在线加密凭证，当前存储写入已平滑回退至 R2 密匣。',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '清除在线加密凭证失败');
    } finally {
      setClearingSecrets(false);
    }
  };

  // --- Tab 2: OAuth Exchange (POST /api/admin/vault/secrets/oauth-exchange) ---
  const playgroundUri = status?.oauthRedirectUris.playground || DEFAULT_PLAYGROUND_URI;
  const activeRedirectUri =
    redirectPreset === 'playground' ? playgroundUri : customRedirectUri.trim();

  const effectiveAuthClientId =
    clientIdInput.trim() || parsedJsonPreview?.clientId || lastKnownClientId;

  const hasStoredClientCreds = Boolean(
    status?.fields.clientId.configured && status?.fields.clientSecret.configured,
  );

  const hasEnoughClientCredsForExchange = Boolean(
    (clientIdInput.trim() && clientSecretInput.trim()) ||
      parsedJsonPreview ||
      hasStoredClientCreds,
  );

  const googleAuthorizeUrl = useMemo(() => {
    if (!effectiveAuthClientId || !activeRedirectUri) return '';
    try {
      const parsed = new URL(activeRedirectUri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    } catch {
      return '';
    }
    const query = new URLSearchParams({
      client_id: effectiveAuthClientId,
      redirect_uri: activeRedirectUri,
      response_type: 'code',
      scope: GOOGLE_DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
  }, [effectiveAuthClientId, activeRedirectUri]);

  const handleOAuthExchange = async (event: FormEvent) => {
    event.preventDefault();
    onError('');

    const code = oauthCodeInput.trim();
    if (!code) {
      onError('请先粘贴 Google 返回的授权码（code）或完整回调 URL。');
      return;
    }
    if (!activeRedirectUri) {
      onError('请填写有效的 OAuth 回调地址（Redirect URI）。');
      return;
    }
    if (!hasEnoughClientCredsForExchange) {
      onError('请先在第 1 步导入 client_secret_*.json 或填写 OAuth Client ID 与 Client Secret。');
      return;
    }

    const payload: VaultSecretsOAuthExchangePayload = {
      code,
      redirectUri: activeRedirectUri,
      autoTest: oauthAutoTest,
    };

    if (clientSecretJson.trim()) payload.clientSecretJson = clientSecretJson.trim();
    if (clientIdInput.trim()) payload.clientId = clientIdInput.trim();
    if (clientSecretInput.trim()) payload.clientSecret = clientSecretInput.trim();
    if (uploadFolderIdInput.trim()) payload.uploadFolderId = uploadFolderIdInput.trim();

    setExchangingCode(true);
    try {
      const rememberedClientId = clientIdInput.trim() || parsedJsonPreview?.clientId || '';
      const res = await apiJson<VaultSecretsOAuthExchangeResponse>(
        '/api/admin/vault/secrets/oauth-exchange',
        {
          method: 'POST',
          json: payload,
        },
      );

      setStatus(res.status);
      if (res.testResult) setLatestTestResult(res.testResult);
      if (rememberedClientId) setLastKnownClientId(rememberedClientId);

      // Wipe transient secrets from inputs
      setOauthCodeInput('');
      setClientIdInput('');
      setClientSecretInput('');
      setClientSecretJson('');
      setJsonFileName('');
      setJsonParseError('');
      setUploadFolderIdInput('');

      await Promise.all([loadStatus(), onSaved ? Promise.resolve(onSaved()) : Promise.resolve()]);

      onStatus(
        res.testResult
          ? res.testResult.ok
            ? '已成功换取 Refresh Token、加密保存并通过写入连通性自检！'
            : `已换取 Refresh Token 并加密保存（自检提示：${res.testResult.summary}）。`
          : '已成功换取 Refresh Token 并加密保存，免重启立即生效！',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '换取 Google OAuth Refresh Token 失败');
    } finally {
      setExchangingCode(false);
    }
  };

  // --- Tab 3: Sync to Cloudflare Worker Secrets ---
  const hasAnySyncableCreds = Boolean(
    status &&
      (status.fields.clientId.configured ||
        status.fields.clientSecret.configured ||
        status.fields.refreshToken.configured ||
        status.fields.uploadFolderId.configured ||
        status.fields.writeMode.configured),
  );

  const handleSyncCloudflare = async () => {
    setSyncingCf(true);
    onError('');
    try {
      const res = await apiJson<VaultSecretsCloudflareSyncResult>(
        '/api/admin/vault/secrets/sync-cloudflare',
        {
          method: 'POST',
          json: {},
        },
      );
      setLatestCfSync(res);
      await loadStatus();
      if (res.ok) {
        onStatus(res.summary);
      } else {
        onError(res.summary);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '推送 Secrets 至 Cloudflare Worker 失败');
    } finally {
      setSyncingCf(false);
    }
  };

  const statusPills: Array<{
    key: string;
    label: string;
    field: VaultSecretFieldStatus | undefined;
    displayValue: string;
  }> = [
    {
      key: 'clientId',
      label: 'Client ID',
      field: status?.fields.clientId,
      displayValue: status?.fields.clientId.configured ? status.fields.clientId.masked : '—',
    },
    {
      key: 'clientSecret',
      label: 'Client Secret',
      field: status?.fields.clientSecret,
      displayValue: status?.fields.clientSecret.configured
        ? status.fields.clientSecret.masked
        : '—',
    },
    {
      key: 'refreshToken',
      label: 'Refresh Token',
      field: status?.fields.refreshToken,
      displayValue: status?.fields.refreshToken.configured
        ? status.fields.refreshToken.masked
        : '—',
    },
    {
      key: 'uploadFolderId',
      label: '上传目录',
      field: status?.fields.uploadFolderId,
      displayValue: status?.fields.uploadFolderId.configured
        ? status.fields.uploadFolderId.masked
        : '—',
    },
    {
      key: 'writeMode',
      label: '写入模式',
      field: status?.fields.writeMode,
      displayValue: status?.fields.writeMode.configured
        ? formatWriteModeDisplay(status.fields.writeMode.masked)
        : 'auto（默认）',
    },
  ];

  const renderClientJsonImportZone = (fileInputRef: React.RefObject<HTMLInputElement | null>) => (
    <div className="space-y-2.5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDraggingFile) setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={handleDropZoneDrop}
        className={[
          'flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-dashed px-4 py-3 transition-colors',
          isDraggingFile
            ? 'border-accent bg-accent/10'
            : parsedJsonPreview
              ? 'border-emerald-500/45 bg-emerald-500/8'
              : 'border-hairline-strong bg-page/70',
        ].join(' ')}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <FileJson
            className={[
              'h-4.5 w-4.5 shrink-0',
              parsedJsonPreview ? 'text-emerald-600 dark:text-emerald-300' : 'text-accent',
            ].join(' ')}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-ink">
              {parsedJsonPreview
                ? `已导入 ${jsonFileName || 'OAuth 客户端 JSON'}（${parsedJsonPreview.kind}）`
                : '拖入或选择 Google Cloud 下载的 client_secret_*.json'}
            </div>
            <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
              {parsedJsonPreview
                ? `已提取 Client ID (${maskPreview(parsedJsonPreview.clientId)}) 与 Client Secret`
                : '本地浏览器解析预览，保存时通过 HTTPS 提交并 AES-256-GCM 加密存储'}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileInputChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="pill-cta-secondary !min-h-[34px] !px-3.5 !text-[12.5px]"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导入 client_secret_*.json</span>
          </button>
          {(clientSecretJson || jsonFileName) && (
            <button
              type="button"
              onClick={handleClearImportedJson}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>清空</span>
            </button>
          )}
        </div>
      </div>

      {jsonParseError && (
        <div className="flex items-start gap-2 rounded-[12px] border border-postmark/40 bg-postmark/10 px-3.5 py-2.5 text-[12px] text-postmark">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{jsonParseError}</span>
        </div>
      )}

      <div>
        <button
          type="button"
          onClick={() => setJsonExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 text-[12px] text-ink-muted hover:text-ink"
        >
          {jsonExpanded ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{jsonExpanded ? '收起 JSON 原文粘贴框' : '或直接粘贴 client_secret_*.json 原文'}</span>
        </button>

        {jsonExpanded && (
          <textarea
            rows={4}
            value={clientSecretJson}
            onChange={(e) => applyClientJsonText(e.target.value, '')}
            placeholder='{"installed":{"client_id":"...apps.googleusercontent.com","client_secret":"GOCSPX-...","redirect_uris":["http://localhost"]}}'
            spellCheck={false}
            className="tabular-nums-mono mt-2 block w-full rounded-[12px] border border-hairline bg-page p-3 text-[12px] text-ink focus:border-accent focus:outline-none"
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Live Status Strip */}
      <div className="rounded-[16px] border border-hairline bg-paper p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={[
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium',
                status?.gdriveReady
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                  : 'border-postmark/35 bg-postmark/10 text-postmark',
              ].join(' ')}
            >
              {status?.gdriveReady ? (
                <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{status?.gdriveReady ? '谷歌云盘写入已就绪' : '当前回退 R2'}</span>
            </span>

            {status?.hasOnlineSecrets && (
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-0.5 text-[11.5px] text-accent">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>在线加密生效中</span>
              </span>
            )}

            {status?.updatedAt && (
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                更新于 {formatLocalDateTime(status.updatedAt)}
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={loadingStatus}
            onClick={() => void loadStatus()}
            className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[11.5px] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
          >
            <RefreshCw
              className={['h-3 w-3', loadingStatus ? 'animate-spin' : ''].join(' ')}
              aria-hidden="true"
            />
            <span>刷新凭据状态</span>
          </button>
        </div>

        {/* 5 Compact Status Pills */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {statusPills.map((item) => {
            const source = item.field?.source ?? 'none';
            const badge = sourceBadgeMeta(source);
            return (
              <div
                key={item.key}
                className="flex min-w-0 flex-col justify-between rounded-[12px] border border-hairline bg-surface/80 px-3 py-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-ink-muted">{item.label}</span>
                  <span
                    className={[
                      'shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium',
                      badge.toneClass,
                    ].join(' ')}
                  >
                    {badge.label}
                  </span>
                </div>
                <div
                  title={item.displayValue}
                  className="tabular-nums-mono mt-1.5 truncate text-[12px] font-medium text-ink"
                >
                  {loadingStatus && !status ? '读取中…' : item.displayValue}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3 Mode Tabs */}
      <div
        role="tablist"
        aria-label="谷歌云盘 Secrets 配置方式"
        className="flex flex-wrap gap-1.5 rounded-[16px] border border-hairline bg-paper p-1.5"
      >
        {(
          [
            {
              id: 'quick' as const,
              label: '快速导入 / 手动填写',
              sub: '免重启即刻生效',
              icon: KeyRound,
            },
            {
              id: 'oauth' as const,
              label: '一键 Google OAuth 换取 Refresh Token',
              sub: '引导向导',
              icon: ShieldCheck,
            },
            {
              id: 'sync' as const,
              label: 'Cloudflare 同步 & 本地 CLI',
              sub: '直推 / 命令',
              icon: Terminal,
            },
          ] as const
        ).map((tab) => {
          const selected = activeTab === tab.id;
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActiveTab(tab.id)}
              className={[
                'inline-flex min-h-[36px] flex-1 basis-[210px] items-center justify-center gap-1.5 rounded-[12px] px-3 py-1.5 text-[12.5px] transition-colors',
                selected
                  ? 'bg-cta-bg font-medium text-cta-text'
                  : 'bg-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
              ].join(' ')}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{tab.label}</span>
              <span
                className={[
                  'hidden rounded-full px-1.5 py-0.5 text-[10px] sm:inline-block',
                  selected ? 'bg-cta-text/15 text-cta-text' : 'bg-surface text-ink-muted',
                ].join(' ')}
              >
                {tab.sub}
              </span>
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: QUICK IMPORT / MANUAL FORM                                 */}
      {/* ================================================================= */}
      {activeTab === 'quick' && (
        <form
          onSubmit={handleSaveSecrets}
          className="space-y-4 rounded-[16px] border border-hairline bg-paper p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-[15px] font-medium text-ink">
              快速导入 / 手动填写（免重启即刻生效）
            </h3>
            <span className="text-[11.5px] text-ink-muted">
              局部更新：留空的密钥项将自动保留原有配置
            </span>
          </div>

          {renderClientJsonImportZone(fileInputTab1Ref)}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-[12.5px] text-ink-muted">
              Client ID
              <input
                type="text"
                value={clientIdInput}
                onChange={(e) => setClientIdInput(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  status?.fields.clientId.configured
                    ? `已配置 ${status.fields.clientId.masked}（留空保持不变）`
                    : 'xxx.apps.googleusercontent.com'
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[11px] border border-hairline bg-page px-3 py-2 text-[12.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="text-[12.5px] text-ink-muted">
              Client Secret
              <div className="relative mt-1">
                <input
                  type={showClientSecret ? 'text' : 'password'}
                  value={clientSecretInput}
                  onChange={(e) => setClientSecretInput(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={
                    status?.fields.clientSecret.configured
                      ? `已配置 ${status.fields.clientSecret.masked}（留空保持不变）`
                      : 'GOCSPX-...'
                  }
                  className="tabular-nums-mono block w-full rounded-[11px] border border-hairline bg-page py-2 pr-10 pl-3 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowClientSecret((prev) => !prev)}
                  aria-label={showClientSecret ? '隐藏 Client Secret' : '显示 Client Secret'}
                  className="absolute top-1/2 right-2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
                >
                  {showClientSecret ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </label>

            <label className="text-[12.5px] text-ink-muted sm:col-span-2">
              Refresh Token
              <div className="relative mt-1">
                <input
                  type={showRefreshToken ? 'text' : 'password'}
                  value={refreshTokenInput}
                  onChange={(e) => setRefreshTokenInput(e.target.value)}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={
                    status?.fields.refreshToken.configured
                      ? `已配置 ${status.fields.refreshToken.masked}（留空保持不变；还没有可切换至「一键 OAuth 换取」标签页）`
                      : '1//0g...（若暂无 Refresh Token，可切换至第 2 个标签页引导获取）'
                  }
                  className="tabular-nums-mono block w-full rounded-[11px] border border-hairline bg-page py-2 pr-10 pl-3 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowRefreshToken((prev) => !prev)}
                  aria-label={showRefreshToken ? '隐藏 Refresh Token' : '显示 Refresh Token'}
                  className="absolute top-1/2 right-2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
                >
                  {showRefreshToken ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </label>

            <label className="text-[12.5px] text-ink-muted">
              谷歌云盘接收文件夹链接或 ID
              <input
                type="text"
                value={uploadFolderIdInput}
                onChange={(e) => setUploadFolderIdInput(e.target.value)}
                spellCheck={false}
                placeholder={
                  status?.fields.uploadFolderId.configured
                    ? `当前目录：${status.fields.uploadFolderId.masked}（留空保持不变）`
                    : '粘贴 drive.google.com/drive/folders/... 或文件夹 ID'
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[11px] border border-hairline bg-page px-3 py-2 text-[12.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="text-[12.5px] text-ink-muted">
              写入模式
              <select
                value={writeModeInput}
                onChange={(e) =>
                  setWriteModeInput(e.target.value as '' | VaultGDriveWriteModeSetting)
                }
                className="mt-1 block w-full rounded-[11px] border border-hairline bg-page px-3 py-2 text-[12.5px] text-ink focus:border-accent focus:outline-none"
              >
                <option value="">
                  保持当前（
                  {status?.fields.writeMode.configured
                    ? formatWriteModeDisplay(status.fields.writeMode.masked)
                    : 'auto'}
                  ）
                </option>
                <option value="auto">auto（自动：优先 OAuth2，其次服务账号）</option>
                <option value="oauth2">oauth2（强制使用个人谷歌云盘 OAuth2）</option>
                <option value="service_account">service_account（强制 Shared Drive 服务账号）</option>
              </select>
            </label>
          </div>

          <div className="rounded-[12px] border border-hairline bg-surface/70 px-3.5 py-2.5 text-[12px] text-ink-muted">
            采用 AES-256-GCM 加密写入 D1，且自动排除于云端 SQL 备份之外；任意留空的密钥项均会保留已有值。
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                checked={autoTestOnSave}
                onChange={(e) => setAutoTestOnSave(e.target.checked)}
                className="h-4 w-4 rounded accent-[var(--color-accent)]"
              />
              <span>保存后自动执行写入连通性自检</span>
            </label>

            {status?.cfDirectSyncAvailable && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
                <input
                  type="checkbox"
                  checked={syncToCfOnSave}
                  onChange={(e) => setSyncToCfOnSave(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--color-accent)]"
                />
                <span>
                  同时一键同步到 Cloudflare Worker Secrets
                  {status.cfWorkerName ? `（${status.cfWorkerName}）` : ''}
                </span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
            <button
              type="submit"
              disabled={savingSecrets}
              className="pill-cta-primary !min-h-[38px] !px-5 !text-[13px] disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{savingSecrets ? '正在加密保存…' : '加密保存并立即生效'}</span>
            </button>

            {status?.hasOnlineSecrets && (
              <div className="flex flex-wrap items-center gap-2">
                {confirmClearStep ? (
                  <>
                    <button
                      type="button"
                      disabled={clearingSecrets}
                      onClick={() => void handleDeleteOnlineSecrets()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-postmark px-4 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{clearingSecrets ? '清除中…' : '确认清除在线加密凭证'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={clearingSecrets}
                      onClick={() => setConfirmClearStep(false)}
                      className="min-h-[34px] rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearStep(true)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-postmark/35 bg-surface px-3.5 text-[12px] font-medium text-postmark hover:bg-surface-hover"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>清除在线加密凭证</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </form>
      )}

      {/* ================================================================= */}
      {/* TAB 2: GUIDED GOOGLE OAUTH EXCHANGE FOR REFRESH TOKEN             */}
      {/* ================================================================= */}
      {activeTab === 'oauth' && (
        <div className="space-y-4 rounded-[16px] border border-hairline bg-paper p-4 sm:p-5">
          <div>
            <h3 className="m-0 text-[15px] font-medium text-ink">
              一键 Google OAuth 换取 Refresh Token（引导向导）
            </h3>
            <p className="mt-1 mb-0 text-[12px] text-ink-muted">
              按以下 3 步完成个人谷歌云盘离线授权，后台自动兑换并 AES-256-GCM 加密保存 Refresh Token，免重启立即启用。
            </p>
          </div>

          {/* Step 1 */}
          <div className="space-y-3 rounded-[14px] border border-hairline bg-surface/65 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="tabular-nums-mono inline-flex h-5 w-5 items-center justify-center rounded-full bg-cta-bg text-[11px] font-semibold text-cta-text">
                  1
                </span>
                <span className="text-[13.5px] font-medium text-ink">
                  导入或填写 Google OAuth Client 凭证
                </span>
              </div>

              {hasStoredClientCreds && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-600 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>已保存 Client 凭证，可直接进入第 2 步</span>
                </span>
              )}
            </div>

            {renderClientJsonImportZone(fileInputTab2Ref)}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-[12px] text-ink-muted">
                OAuth Client ID
                <input
                  type="text"
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    status?.fields.clientId.configured
                      ? `已存 ${status.fields.clientId.masked}（输入完整值可直开下方授权页）`
                      : 'xxx.apps.googleusercontent.com'
                  }
                  className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                />
              </label>

              <label className="text-[12px] text-ink-muted">
                OAuth Client Secret
                <div className="relative mt-1">
                  <input
                    type={showClientSecret ? 'text' : 'password'}
                    value={clientSecretInput}
                    onChange={(e) => setClientSecretInput(e.target.value)}
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={
                      status?.fields.clientSecret.configured
                        ? `已存 ${status.fields.clientSecret.masked}（留空将自动复用）`
                        : 'GOCSPX-...'
                    }
                    className="tabular-nums-mono block w-full rounded-[10px] border border-hairline bg-page py-1.5 pr-9 pl-3 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowClientSecret((prev) => !prev)}
                    aria-label={showClientSecret ? '隐藏 Client Secret' : '显示 Client Secret'}
                    className="absolute top-1/2 right-1.5 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
                  >
                    {showClientSecret ? (
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </label>
            </div>
          </div>

          {/* Step 2 */}
          <div className="space-y-3 rounded-[14px] border border-hairline bg-surface/65 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="tabular-nums-mono inline-flex h-5 w-5 items-center justify-center rounded-full bg-cta-bg text-[11px] font-semibold text-cta-text">
                  2
                </span>
                <span className="text-[13.5px] font-medium text-ink">
                  配置回调地址（Redirect URI）并打开 Google 授权页
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5" role="group" aria-label="选择回调地址模式">
                <button
                  type="button"
                  onClick={() => setRedirectPreset('playground')}
                  className={[
                    'min-h-[28px] rounded-full px-3 text-[11.5px] transition-colors',
                    redirectPreset === 'playground'
                      ? 'bg-cta-bg font-medium text-cta-text'
                      : 'border border-hairline bg-page text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  OAuth Playground（推荐）
                </button>
                <button
                  type="button"
                  onClick={() => setRedirectPreset('custom')}
                  className={[
                    'min-h-[28px] rounded-full px-3 text-[11.5px] transition-colors',
                    redirectPreset === 'custom'
                      ? 'bg-cta-bg font-medium text-cta-text'
                      : 'border border-hairline bg-page text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  自定义 Redirect URI
                </button>
              </div>
            </div>

            {redirectPreset === 'custom' && (
              <div className="space-y-1.5">
                <input
                  type="url"
                  value={customRedirectUri}
                  onChange={(e) => setCustomRedirectUri(e.target.value)}
                  placeholder="https://... 或 http://127.0.0.1:43123/callback"
                  spellCheck={false}
                  className="tabular-nums-mono block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                />
                {parsedJsonPreview && parsedJsonPreview.redirectUris.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-muted">
                    <span>JSON 中检测到的 URI：</span>
                    {parsedJsonPreview.redirectUris.slice(0, 4).map((uri) => (
                      <button
                        key={uri}
                        type="button"
                        onClick={() => setCustomRedirectUri(uri)}
                        className="tabular-nums-mono rounded-full border border-hairline bg-page px-2 py-0.5 text-[11px] text-accent hover:bg-surface-hover"
                      >
                        {uri}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-hairline bg-page px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px] text-ink-muted">
                  当前 Redirect URI（需加入 Google Cloud OAuth 客户端「已获授权的重定向 URI」）
                </div>
                <code className="tabular-nums-mono mt-0.5 block truncate text-[12px] text-ink">
                  {activeRedirectUri || '（请填写有效的 https:// 或 http://127.0.0.1 回调地址）'}
                </code>
              </div>

              <button
                type="button"
                disabled={!activeRedirectUri}
                onClick={() =>
                  void handleCopyWithFeedback('redirect_uri', activeRedirectUri, ' Redirect URI ')
                }
                className="inline-flex min-h-[30px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[11.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-45"
              >
                {copiedKey === 'redirect_uri' ? (
                  <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedKey === 'redirect_uri' ? '已复制' : '复制 Redirect URI'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {googleAuthorizeUrl ? (
                <a
                  href={googleAuthorizeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pill-cta-secondary !min-h-[36px] !px-4 !text-[12.5px]"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>打开 Google 授权页</span>
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  className="pill-cta-secondary !min-h-[36px] !cursor-not-allowed !px-4 !text-[12.5px] opacity-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>打开 Google 授权页</span>
                </button>
              )}

              <span className="text-[12px] text-ink-muted">
                {googleAuthorizeUrl
                  ? '授权完成后，从跳转页面的地址栏或 OAuth Playground 复制 code（或整个回调 URL）填到第 3 步。'
                  : hasStoredClientCreds
                    ? '服务端仅返回脱敏 Client ID；如需直开授权页请在第 1 步导入 JSON 或填入完整 Client ID（若已有 code 可直接跳至第 3 步提交）。'
                    : '请先在第 1 步导入 client_secret_*.json 或填写 OAuth Client ID，再一键打开 Google 授权页。'}
              </span>
            </div>
          </div>

          {/* Step 3 */}
          <form
            onSubmit={handleOAuthExchange}
            className="space-y-3 rounded-[14px] border border-hairline bg-surface/65 p-4"
          >
            <div className="flex items-center gap-2">
              <span className="tabular-nums-mono inline-flex h-5 w-5 items-center justify-center rounded-full bg-cta-bg text-[11px] font-semibold text-cta-text">
                3
              </span>
              <span className="text-[13.5px] font-medium text-ink">
                粘贴授权码（code）或完整回调 URL，一键兑换并保存
              </span>
            </div>

            <label className="block text-[12px] text-ink-muted">
              Google 授权码（code）或完整回调地址
              <textarea
                rows={2}
                value={oauthCodeInput}
                onChange={(e) => setOauthCodeInput(e.target.value)}
                spellCheck={false}
                placeholder="例如：4/0AeaYSH... 或直接粘贴 https://developers.google.com/oauthplayground/?code=4/0AeaYSH...&scope=..."
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page p-2.5 text-[12px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block text-[12px] text-ink-muted">
              谷歌云盘接收文件夹链接或 ID（可选）
              <input
                type="text"
                value={uploadFolderIdInput}
                onChange={(e) => setUploadFolderIdInput(e.target.value)}
                spellCheck={false}
                placeholder={
                  status?.fields.uploadFolderId.configured
                    ? `当前目录：${status.fields.uploadFolderId.masked}（留空保持不变）`
                    : '可选：粘贴谷歌云盘文件夹链接或目录 ID'
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
                <input
                  type="checkbox"
                  checked={oauthAutoTest}
                  onChange={(e) => setOauthAutoTest(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--color-accent)]"
                />
                <span>换取保存后自动执行写入连通性自检</span>
              </label>

              <button
                type="submit"
                disabled={exchangingCode || !oauthCodeInput.trim()}
                className="pill-cta-primary !min-h-[38px] !px-5 !text-[13px] disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>
                  {exchangingCode
                    ? '正在兑换并加密保存…'
                    : '一键换取 Refresh Token 并加密保存'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: CLOUDFLARE DIRECT SYNC & LOCAL ONE-CLICK CLI               */}
      {/* ================================================================= */}
      {activeTab === 'sync' && (
        <div className="space-y-4 rounded-[16px] border border-hairline bg-paper p-4 sm:p-5">
          {/* 3A. Cloudflare Direct Sync */}
          <div className="rounded-[14px] border border-hairline bg-surface/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CloudUpload className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h3 className="m-0 text-[14.5px] font-medium text-ink">
                    一键直推到 Cloudflare Worker Secrets
                  </h3>
                  {status?.cfWorkerName && (
                    <span className="tabular-nums-mono rounded-full border border-hairline bg-page px-2 py-0.5 text-[11px] text-ink-muted">
                      Worker: {status.cfWorkerName}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 mb-0 text-[12px] text-ink-muted">
                  将当前已生效的 OAuth 凭据、上传目录与写入模式直接写入 Cloudflare Worker Secrets，实现代码部署与环境变量持久同步。
                </p>
              </div>

              <button
                type="button"
                disabled={syncingCf || !status?.cfDirectSyncAvailable || !hasAnySyncableCreds}
                onClick={() => void handleSyncCloudflare()}
                className="pill-cta-primary !min-h-[36px] shrink-0 !px-4 !text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CloudUpload
                  className={['h-3.5 w-3.5', syncingCf ? 'animate-pulse' : ''].join(' ')}
                  aria-hidden="true"
                />
                <span>
                  {syncingCf ? '正在直推 Secrets…' : '一键直推到 Cloudflare Worker Secrets'}
                </span>
              </button>
            </div>

            {!status?.cfDirectSyncAvailable ? (
              <div className="mt-3 rounded-[11px] border border-hairline bg-page px-3.5 py-2.5 text-[12px] text-ink-muted">
                当前 Worker 尚未配置直推所需的环境变量（
                <code className="tabular-nums-mono text-ink">CF_API_TOKEN</code>、
                <code className="tabular-nums-mono text-ink">CF_ACCOUNT_ID</code>、
                <code className="tabular-nums-mono text-ink">CF_WORKER_NAME</code>
                ）。其中 <code className="tabular-nums-mono text-ink">CF_API_TOKEN</code> 需具备{' '}
                <strong className="font-medium text-ink">Account → Workers Scripts → Edit</strong>{' '}
                权限；你也可以直接使用下方本地一键 CLI 命令完成配置。
              </div>
            ) : !hasAnySyncableCreds ? (
              <div className="mt-3 rounded-[11px] border border-postmark/30 bg-postmark/10 px-3.5 py-2.5 text-[12px] text-postmark">
                当前尚未保存任何非空云盘凭据，请先在「快速导入」或「一键 OAuth 换取」标签页保存凭据后再执行直推。
              </div>
            ) : null}
          </div>

          {/* 3B. Local Interactive CLI Commands */}
          <div className="space-y-3 rounded-[14px] border border-hairline bg-surface/70 p-4">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
              <h3 className="m-0 text-[14.5px] font-medium text-ink">
                本地零依赖一键 CLI 向导（自动起回环回调并写入密钥）
              </h3>
            </div>

            <div className="space-y-2.5">
              {/* Dev vars command */}
              <div className="rounded-[12px] border border-hairline bg-page p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-ink">
                    1. 写入本地开发环境 <code className="tabular-nums-mono">.dev.vars</code>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyWithFeedback('cli_dev', CLI_DEV_VARS_CMD, '本地 .dev.vars 命令')
                    }
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                  >
                    {copiedKey === 'cli_dev' ? (
                      <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copiedKey === 'cli_dev' ? '已复制' : '复制命令'}</span>
                  </button>
                </div>
                <pre className="tabular-nums-mono mt-2 mb-0 overflow-x-auto rounded-[8px] bg-surface px-3 py-2 text-[12px] text-ink">
                  <code>{CLI_DEV_VARS_CMD}</code>
                </pre>
              </div>

              {/* Prod sync command */}
              <div className="rounded-[12px] border border-hairline bg-page p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-ink">
                    2. 交互式授权并直推生产环境 Cloudflare Worker Secrets
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyWithFeedback('cli_prod', CLI_PROD_CMD, '生产环境 CLI 命令')
                    }
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                  >
                    {copiedKey === 'cli_prod' ? (
                      <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copiedKey === 'cli_prod' ? '已复制' : '复制命令'}</span>
                  </button>
                </div>
                <pre className="tabular-nums-mono mt-2 mb-0 overflow-x-auto rounded-[8px] bg-surface px-3 py-2 text-[12px] text-ink">
                  <code>{CLI_PROD_CMD}</code>
                </pre>
              </div>

              {/* Windows PowerShell wrangler secret bulk template */}
              <div className="rounded-[12px] border border-hairline bg-page p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-ink">
                    3. Windows PowerShell <code className="tabular-nums-mono">wrangler secret bulk</code>{' '}
                    安全占位模板
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyWithFeedback(
                        'ps_bulk',
                        POWERSHELL_BULK_TEMPLATE,
                        ' PowerShell 模板',
                      )
                    }
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                  >
                    {copiedKey === 'ps_bulk' ? (
                      <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>{copiedKey === 'ps_bulk' ? '已复制' : '复制模板'}</span>
                  </button>
                </div>
                <p className="mt-1 mb-0 text-[11.5px] text-ink-muted">
                  模板仅含安全占位符（绝不回显服务端已保存的明文密钥），替换尖括号内容后在本地 PowerShell 执行即可。
                </p>
                <pre className="tabular-nums-mono mt-2 mb-0 overflow-x-auto rounded-[8px] bg-surface px-3 py-2.5 text-[11.5px] leading-relaxed text-ink">
                  <code>{POWERSHELL_BULK_TEMPLATE}</code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* INLINE DIAGNOSTIC RESULT: testResult                              */}
      {/* ================================================================= */}
      {latestTestResult && (
        <div
          className={[
            'rounded-[16px] border bg-paper p-4 text-[12.5px]',
            latestTestResult.ok ? 'border-accent/40' : 'border-postmark/40',
          ].join(' ')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-ink">
              {latestTestResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
              )}
              <span>写入连通性自检：{latestTestResult.summary}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {latestTestResult.latencyMs} ms · {formatLocalDateTime(latestTestResult.checkedAt)}
              </span>
              <button
                type="button"
                aria-label="关闭自检摘要"
                onClick={() => setLatestTestResult(null)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div className="rounded-[10px] bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-muted">鉴权模式</div>
              <div className="tabular-nums-mono mt-0.5 font-medium text-ink">
                {latestTestResult.authMode === 'oauth2'
                  ? 'OAuth2 个人盘'
                  : latestTestResult.authMode === 'service_account'
                    ? 'Shared Drive'
                    : '未配置'}
              </div>
            </div>
            <div className="rounded-[10px] bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-muted">令牌换取</div>
              <div
                className={[
                  'mt-0.5 font-medium',
                  latestTestResult.tokenOk ? 'text-accent' : 'text-postmark',
                ].join(' ')}
              >
                {latestTestResult.tokenOk ? '通过' : '未通过'}
              </div>
            </div>
            <div className="rounded-[10px] bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-muted">目标目录</div>
              <div
                className={[
                  'mt-0.5 truncate font-medium',
                  latestTestResult.folderOk ? 'text-accent' : 'text-postmark',
                ].join(' ')}
                title={latestTestResult.folderName ?? latestTestResult.folderId ?? ''}
              >
                {latestTestResult.folderOk
                  ? latestTestResult.folderName || '已找到'
                  : '不可访问'}
              </div>
            </div>
            <div className="rounded-[10px] bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-muted">云盘类型</div>
              <div className="mt-0.5 font-medium text-ink">
                {latestTestResult.driveKind === 'my_drive'
                  ? '个人 My Drive'
                  : latestTestResult.driveKind === 'shared_drive'
                    ? 'Shared Drive'
                    : '未知'}
              </div>
            </div>
            <div className="rounded-[10px] bg-surface px-3 py-2">
              <div className="text-[11px] text-ink-muted">写入探针</div>
              <div
                className={[
                  'mt-0.5 font-medium',
                  latestTestResult.writeProbeOk === true
                    ? 'text-accent'
                    : latestTestResult.writeProbeOk === false
                      ? 'text-postmark'
                      : 'text-ink-muted',
                ].join(' ')}
              >
                {latestTestResult.writeProbeOk === true
                  ? '创建并清理成功'
                  : latestTestResult.writeProbeOk === false
                    ? '写入失败'
                    : latestTestResult.canAddChildren
                      ? '未执行探针'
                      : '无写入权限'}
              </div>
            </div>
          </div>

          {latestTestResult.error && (
            <p className="mt-2.5 mb-0 text-[12px] text-postmark">
              错误详情：{latestTestResult.error}
            </p>
          )}

          {latestTestResult.warnings.length > 0 && (
            <ul className="mt-2 mb-0 list-disc space-y-1 pl-4 text-[12px] text-postmark">
              {latestTestResult.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* INLINE RESULT CARD: cfSync PER-KEY TABLE                          */}
      {/* ================================================================= */}
      {latestCfSync && (
        <div
          className={[
            'rounded-[16px] border bg-paper p-4 text-[12.5px]',
            latestCfSync.ok ? 'border-accent/40' : 'border-postmark/40',
          ].join(' ')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-ink">
              {latestCfSync.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
              )}
              <span>Cloudflare Secrets 同步：{latestCfSync.summary}</span>
            </div>
            <div className="flex items-center gap-2">
              {latestCfSync.workerName && (
                <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                  {latestCfSync.workerName}
                </span>
              )}
              <button
                type="button"
                aria-label="关闭 Cloudflare 同步结果"
                onClick={() => setLatestCfSync(null)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {latestCfSync.results.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-[12px] border border-hairline bg-surface/60">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-hairline text-ink-muted">
                    <th className="px-3 py-2 font-medium">Secret 键名</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 font-medium">说明</th>
                  </tr>
                </thead>
                <tbody>
                  {latestCfSync.results.map((row) => (
                    <tr key={row.name} className="border-b border-hairline last:border-b-0">
                      <td className="tabular-nums-mono px-3 py-2 font-medium text-ink">
                        {row.name}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={[
                            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                            row.ok
                              ? 'bg-accent/12 text-accent'
                              : 'bg-postmark/15 text-postmark',
                          ].join(' ')}
                        >
                          {row.ok ? '已同步' : '失败'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-ink-muted">
                        {row.ok ? '已写入 Worker Secret' : row.error || '同步失败'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {hasCloudflarePermissionHint(latestCfSync) && (
            <div className="mt-3 flex items-start gap-2 rounded-[12px] border border-postmark/35 bg-postmark/10 px-3.5 py-2.5 text-[12px] text-postmark">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-medium">权限排查建议</div>
                <div className="mt-0.5 text-ink">
                  请前往 Cloudflare Dashboard → My Profile → API Tokens，编辑{' '}
                  <code className="tabular-nums-mono">CF_API_TOKEN</code> 并添加{' '}
                  <strong>Account → Workers Scripts → Edit</strong>{' '}
                  权限，或改用「本地一键 CLI 命令」通过本机 Wrangler 推送。
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
