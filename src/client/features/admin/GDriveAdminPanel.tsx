import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  FileText,
  Folder,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type {
  GDriveAdminStatus,
  GDriveBrowseItem,
  GDriveBrowseResponse,
  GDriveShareCreateResponse,
  GDriveShareSummary,
} from '../../../shared/gdrive-types';
import { apiJson } from '../../lib/api';

type Props = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type Crumb = { id: string; name: string };

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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

export default function GDriveAdminPanel({ onStatus, onError }: Props) {
  const [status, setStatus] = useState<GDriveAdminStatus | null>(null);
  const [shares, setShares] = useState<GDriveShareSummary[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  const [browse, setBrowse] = useState<GDriveBrowseResponse | null>(null);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [selectedTarget, setSelectedTarget] = useState<{
    id: string;
    name: string;
    kind: 'file' | 'folder';
  } | null>(null);
  const [customPasscode, setCustomPasscode] = useState('');
  const [maxDownloads, setMaxDownloads] = useState(20);
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [lastCreated, setLastCreated] = useState<GDriveShareCreateResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadFolder = useCallback(
    async (folderId?: string, nextTrail?: Crumb[]) => {
      setBrowsing(true);
      onError('');
      try {
        const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
        const res = await apiJson<GDriveBrowseResponse>(`/api/gdrive/admin/browse${qs}`, {
          cache: 'no-store',
        });
        setBrowse(res);
        if (nextTrail) {
          setCrumbs(nextTrail);
        } else {
          setCrumbs([{ id: res.folderId, name: res.folderName || '专用共享目录' }]);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : '读取谷歌云盘目录失败');
      } finally {
        setBrowsing(false);
      }
    },
    [onError],
  );

  const loadAll = useCallback(async () => {
    setLoadingInit(true);
    onError('');
    try {
      const [st, sh] = await Promise.all([
        apiJson<GDriveAdminStatus>('/api/gdrive/admin/status', { cache: 'no-store' }),
        apiJson<{ shares: GDriveShareSummary[] }>('/api/gdrive/admin/shares', { cache: 'no-store' }),
      ]);
      setStatus(st);
      setShares(Array.isArray(sh.shares) ? sh.shares : []);
      if (st.configured) {
        await loadFolder();
      } else {
        setBrowse(null);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载谷歌云盘状态失败');
    } finally {
      setLoadingInit(false);
    }
  }, [loadFolder, onError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleLoadMore = async () => {
    if (!browse?.nextPageToken || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        folderId: browse.folderId,
        pageToken: browse.nextPageToken,
      });
      const more = await apiJson<GDriveBrowseResponse>(`/api/gdrive/admin/browse?${params.toString()}`, {
        cache: 'no-store',
      });
      setBrowse((prev) =>
        prev
          ? {
              ...more,
              items: [...prev.items, ...more.items],
            }
          : more,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载更多云盘文件失败');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleEnterFolder = (item: GDriveBrowseItem) => {
    const nextTrail = [...crumbs, { id: item.id, name: item.name }];
    void loadFolder(item.id, nextTrail);
  };

  const handleCrumbClick = (idx: number) => {
    const target = crumbs[idx];
    if (!target) return;
    void loadFolder(target.id, crumbs.slice(0, idx + 1));
  };

  const handleCreateShare = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedTarget || creating) return;
    setCreating(true);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<GDriveShareCreateResponse>('/api/gdrive/admin/shares', {
        method: 'POST',
        body: JSON.stringify({
          driveFileId: selectedTarget.id,
          passcode: customPasscode.trim() || undefined,
          maxDownloads,
          expiresInHours,
          note: note.trim(),
        }),
      });
      setLastCreated(res);
      setShares((prev) => [res.share, ...prev]);
      setSelectedTarget(null);
      setCustomPasscode('');
      setNote('');
      onStatus(`已为「${res.share.name}」生成云盘提取口令 ${res.passcode}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '生成云盘提取口令失败');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (share: GDriveShareSummary) => {
    if (revokingId) return;
    setRevokingId(share.id);
    onError('');
    onStatus('');
    try {
      const res = await apiJson<{ ok: boolean; revokedAt: string }>(
        `/api/gdrive/admin/shares/${encodeURIComponent(share.id)}/revoke`,
        { method: 'POST' },
      );
      setShares((prev) =>
        prev.map((item) =>
          item.id === share.id ? { ...item, revokedAt: res.revokedAt, active: false } : item,
        ),
      );
      onStatus(`已撤销「${share.name}」的云盘访问授权，现有下载票据已立即失效。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '撤销云盘分享失败');
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async (key: string, value: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="space-y-6">
      {/* Status & Security Overview */}
      <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[17px] font-medium text-ink">
              <Cloud className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
              <span>谷歌云盘受控代理（零 R2 存储占用）</span>
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-ink-muted">
              使用最小权限 Google Service Account 仅绑定 1 个专用共享文件夹，访客通过本站域名凭口令流式下载（支持 Range 断点续传与 Google 文档导出），不暴露云盘其他私人文件。
            </p>
          </div>
          <button
            type="button"
            disabled={loadingInit || browsing}
            onClick={() => void loadAll()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingInit || browsing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>刷新</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-[14px] bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">接入状态</div>
            <div className="mt-1 flex items-center gap-1.5 text-[14px] font-medium text-ink">
              <ShieldCheck
                className={`h-4 w-4 ${status?.configured ? 'text-accent' : 'text-ink-muted'}`}
                aria-hidden="true"
              />
              <span>{loadingInit ? '检测中…' : status?.configured ? '已就绪（只读受控）' : '尚未配置凭据'}</span>
            </div>
          </div>
          <div className="rounded-[14px] bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">服务账号</div>
            <div className="tabular-nums-mono mt-1 truncate text-[13px] text-ink">
              {status?.accountEmailMasked ?? '未绑定'}
            </div>
          </div>
          <div className="rounded-[14px] bg-paper px-4 py-3">
            <div className="text-[11.5px] text-ink-muted">活跃分享 / 历史总计</div>
            <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
              {status ? `${status.activeShareCount} / ${status.shareCount}` : '—'}
            </div>
          </div>
        </div>

        {!loadingInit && !status?.configured && (
          <div className="mt-5 rounded-[16px] border border-hairline bg-paper p-4 text-[13px] leading-relaxed text-ink">
            <div className="font-medium text-ink">5 分钟最小权限配置步骤</div>
            <ol className="mt-2 mb-0 list-decimal space-y-1.5 pl-5 text-ink-muted">
              <li>
                在 Google Cloud Console 启用 <code className="text-ink">Google Drive API</code>，新建一个 Service Account 并导出 JSON 密钥文件。
              </li>
              <li>
                在 Google Drive 新建 1 个专用文件夹（例如 <code className="text-ink">SiteShare</code>），点击「共享」仅将它共享给该 Service Account 邮箱（角色选 <strong>查看者 / Viewer</strong>），并从浏览器地址栏复制该文件夹 ID。
              </li>
              <li>
                线上通过 Wrangler Secret 写入（私钥绝不入 Git 仓库）：
                <pre className="mt-1.5 overflow-x-auto rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[11.5px] text-ink">
{`npx wrangler secret put GDRIVE_SERVICE_ACCOUNT_JSON --config wrangler.production.jsonc
npx wrangler secret put GDRIVE_ROOT_FOLDER_ID --config wrangler.production.jsonc`}
                </pre>
                本地预览可在 <code className="text-ink">.dev.vars</code> 中填写 <code className="text-ink">GDRIVE_SERVICE_ACCOUNT_EMAIL</code>、<code className="text-ink">GDRIVE_PRIVATE_KEY</code> 与 <code className="text-ink">GDRIVE_ROOT_FOLDER_ID</code>。
              </li>
            </ol>
          </div>
        )}
      </section>

      {/* Newly Created Passcode Slip (shown once) */}
      {lastCreated && (
        <section
          role="status"
          className="rounded-[18px] border border-accent/40 bg-surface p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] font-medium text-ink">
              已签发云盘口令：{lastCreated.share.name}（{lastCreated.share.kind === 'folder' ? '目录浏览' : '单文件'}）
            </div>
            <button
              type="button"
              onClick={() => setLastCreated(null)}
              className="text-[12px] text-ink-muted hover:text-ink"
            >
              收起
            </button>
          </div>
          <p className="mt-1 mb-0 text-[12px] text-ink-muted">
            安全提示：系统仅保存加盐哈希，明文口令仅在此刻展示一次，请及时复制发给收件人。
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="tabular-nums-mono rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[15px] font-semibold tracking-[0.14em] text-ink">
              {lastCreated.passcode}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy('code', lastCreated.passcode)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
            >
              {copiedKey === 'code' ? <Check className="h-3.5 w-3.5 text-accent" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedKey === 'code' ? '已复制口令' : '复制口令'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopy('url', lastCreated.shareUrl)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
            >
              {copiedKey === 'url' ? <Check className="h-3.5 w-3.5 text-accent" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedKey === 'url' ? '已复制提取链接' : '复制提取链接'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Share Creation Drawer */}
      {selectedTarget && (
        <section className="rounded-[20px] border border-accent/40 bg-surface p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 flex items-center gap-2 text-[15px] font-medium text-ink">
              <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>
                为「{selectedTarget.name}」生成{selectedTarget.kind === 'folder' ? '目录浏览' : '单文件'}提取口令
              </span>
            </h3>
            <button
              type="button"
              onClick={() => setSelectedTarget(null)}
              className="text-[12.5px] text-ink-muted hover:text-ink"
            >
              取消
            </button>
          </div>

          <form onSubmit={handleCreateShare} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block text-[12px] text-ink-muted">
              <span>自定义 6 位口令（留空自动生成）</span>
              <input
                type="text"
                value={customPasscode}
                onChange={(e) => setCustomPasscode(e.target.value)}
                maxLength={6}
                placeholder="如 K8M2P9"
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12px] text-ink-muted">
              <span>最大提取次数（1–500）</span>
              <input
                type="number"
                min={1}
                max={500}
                value={maxDownloads}
                onChange={(e) => setMaxDownloads(Number(e.target.value))}
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12px] text-ink-muted">
              <span>有效时长（小时，1–720）</span>
              <input
                type="number"
                min={1}
                max={720}
                value={expiresInHours}
                onChange={(e) => setExpiresInHours(Number(e.target.value))}
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12px] text-ink-muted">
              <span>收件人备注（可选）</span>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder="例如：川西 RAW 原片包"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13.5px] text-ink"
              />
            </label>
            <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
              <button
                type="submit"
                disabled={creating}
                className="pill-cta-primary min-h-[38px] text-[13px] disabled:opacity-50"
              >
                {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>{creating ? '生成中…' : '签发云盘口令'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Drive Folder Browser */}
      {status?.configured && (
        <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <nav aria-label="云盘目录路径" className="flex flex-wrap items-center gap-1 text-[13px]">
              {crumbs.map((c, idx) => (
                <span key={c.id} className="inline-flex items-center gap-1">
                  {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />}
                  <button
                    type="button"
                    onClick={() => handleCrumbClick(idx)}
                    className={`rounded-md px-1.5 py-0.5 hover:bg-surface-hover ${
                      idx === crumbs.length - 1 ? 'font-medium text-ink' : 'text-ink-muted'
                    }`}
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>

            {browse && (
              <button
                type="button"
                onClick={() =>
                  setSelectedTarget({
                    id: browse.folderId,
                    name: browse.folderName || '当前目录',
                    kind: 'folder',
                  })
                }
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
              >
                <KeyRound className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>分享当前整个目录</span>
              </button>
            )}
          </div>

          {browsing ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>正在读取谷歌云盘目录…</span>
            </div>
          ) : browse && browse.items.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-ink-muted">
              该共享目录暂时为空。把文件放进 Google Drive 对应的专用文件夹后点击刷新即可显示。
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-hairline rounded-[14px] border border-hairline bg-paper">
              {(browse?.items ?? []).map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    {item.kind === 'folder' ? (
                      <Folder className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      {item.kind === 'folder' ? (
                        <button
                          type="button"
                          onClick={() => handleEnterFolder(item)}
                          className="truncate text-left text-[13.5px] font-medium text-ink hover:text-accent hover:underline"
                        >
                          {item.name}
                        </button>
                      ) : (
                        <div className="truncate text-[13.5px] text-ink">{item.name}</div>
                      )}
                      <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                        {item.kind === 'folder'
                          ? '文件夹'
                          : item.isGoogleWorkspaceDoc
                            ? `Google 文档 · 可导出 ${item.exportFormats.join('/').toUpperCase()}`
                            : formatBytes(item.sizeBytes)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTarget({ id: item.id, name: item.name, kind: item.kind })
                    }
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:border-accent hover:text-accent"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>生成口令</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {browse?.nextPageToken && (
            <div className="mt-3 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>加载更多</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Existing Shares Table */}
      <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <h3 className="m-0 text-[16px] font-medium text-ink">已签发的云盘分享 ({shares.length})</h3>
        {shares.length === 0 ? (
          <p className="mt-3 mb-0 text-[13px] text-ink-muted">暂无云盘分享记录。</p>
        ) : (
          <ul className="mt-4 divide-y divide-hairline rounded-[14px] border border-hairline bg-paper">
            {shares.map((share) => (
              <li key={share.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium text-ink">{share.name}</span>
                    <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                      {share.kind === 'folder' ? '目录' : '单文件'}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] ${
                        share.active
                          ? 'bg-accent/15 text-accent'
                          : 'bg-surface text-ink-muted'
                      }`}
                    >
                      {share.revokedAt ? '已撤销' : share.active ? '生效中' : '已失效/耗尽'}
                    </span>
                  </div>
                  <div className="tabular-nums-mono mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-ink-muted">
                    <span>
                      已提取 {share.downloads} / {share.maxDownloads}
                    </span>
                    <span>到期 {formatLocalDateTime(share.expiresAt)}</span>
                    {share.sizeBytes > 0 && <span>{formatBytes(share.sizeBytes)}</span>}
                    {share.note && <span className="text-ink">备注：{share.note}</span>}
                  </div>
                </div>
                {share.revokedAt === null && (
                  <button
                    type="button"
                    disabled={revokingId === share.id}
                    onClick={() => void handleRevoke(share)}
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:border-postmark disabled:opacity-50"
                  >
                    <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{revokingId === share.id ? '撤销中…' : '立即撤销'}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
