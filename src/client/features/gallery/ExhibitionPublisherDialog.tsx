import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, MapPinOff, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { ExhibitionRecord, UniverseVisibility } from '../../../shared/v70-contracts';
import { copyTextSafe } from '../../components/clipboard-safe';
import { useOverlayDialogA11y } from '../../components/use-dialog-a11y';
import { apiJson } from '../../lib/api';

export interface ExhibitionCandidateItem {
  mediaId: string;
  title: string;
  caption: string;
  thumbnailUrl: string;
  locationLabel?: string | null;
  authorLabel?: string;
  visibilityLabel?: string;
  dominantHex?: string;
}

export interface ExhibitionPublisherDialogProps {
  open: boolean;
  onClose: () => void;
  candidates: readonly ExhibitionCandidateItem[];
  onPublished?: (result: { exhibition: ExhibitionRecord; shareToken: string }) => void;
  onOpenExhibition?: (href: string) => void;
}

interface DraftItemState {
  selected: boolean;
  story: string;
  showLocation: boolean;
  dominantHex: string;
  wallIndex: number;
}

export function ExhibitionPublisherDialog({
  open,
  onClose,
  candidates,
  onPublished,
  onOpenExhibition,
}: ExhibitionPublisherDialogProps) {
  const [title, setTitle] = useState('光影行记 · 3D 摄影展');
  const [subtitle, setSubtitle] = useState('');
  const [themePreset, setThemePreset] = useState<ExhibitionRecord['themePreset']>('darkroom');
  const [visibility, setVisibility] = useState<UniverseVisibility>('public');
  const [itemStates, setItemStates] = useState<Record<string, DraftItemState>>({});
  const [privacyConfirmed, setPrivacyConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [publishedResult, setPublishedResult] = useState<{
    exhibition: ExhibitionRecord;
    shareToken: string;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copyError, setCopyError] = useState('');

  useOverlayDialogA11y(open, onClose);

  useEffect(() => {
    if (!open) return;
    setError('');
    setPublishedResult(null);
    setPrivacyConfirmed(false);
    setCopiedLink(false);
    setCopyError('');
    const initial: Record<string, DraftItemState> = {};
    candidates.slice(0, 40).forEach((item, idx) => {
      initial[item.mediaId] = {
        selected: idx < 12,
        story: item.caption || '',
        showLocation: false, // Privacy-first default: hide location unless explicitly enabled
        dominantHex: item.dominantHex || '#334155',
        wallIndex: idx % 4,
      };
    });
    setItemStates(initial);
  }, [candidates, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const selectedCandidates = candidates.filter((c) => itemStates[c.mediaId]?.selected);

  const handlePublish = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (!title.trim()) {
      setError('请填写 3D 展馆标题。');
      return;
    }
    if (selectedCandidates.length === 0) {
      setError('请至少勾选 1 张作品加入展馆。');
      return;
    }
    if (visibility !== 'private' && !privacyConfirmed) {
      setError('发布非私密展馆前，请先确认已完成逐件作者、可见范围与位置隐私核对。');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const items = selectedCandidates.slice(0, 60).map((c, idx) => {
        const st = itemStates[c.mediaId];
        return {
          mediaId: c.mediaId,
          dominantHex: st?.dominantHex || '#334155',
          wallIndex: st?.wallIndex ?? idx % 4,
          story: (st?.story ?? '').trim().slice(0, 400),
          showLocation: st?.showLocation === true,
        };
      });

      const res = await apiJson<{ exhibition: ExhibitionRecord; shareToken: string }>(
        '/api/exhibitions',
        {
          method: 'POST',
          json: {
            title: title.trim(),
            subtitle: subtitle.trim(),
            themePreset,
            visibility,
            items,
          },
        },
      );
      setPublishedResult(res);
      onPublished?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发布 3D 展馆失败');
    } finally {
      setSubmitting(false);
    }
  };

  const sharePath = publishedResult?.shareToken
    ? `/exhibition/${encodeURIComponent(publishedResult.shareToken)}`
    : '';
  const shareFullUrl =
    sharePath && typeof window !== 'undefined'
      ? `${window.location.origin}${sharePath}`
      : sharePath;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="发布 3D 摄影展馆"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 backdrop-blur-xs sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-[820px] overflow-y-auto rounded-[24px] border border-hairline-strong bg-surface p-5 shadow-2xl sm:p-6">
        <div className="flex items-center justify-between gap-3 border-b border-hairline pb-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">发布 3D 摄影展馆</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭发布展馆弹窗"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {publishedResult ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-[18px] border border-accent/40 bg-paper p-4">
              <div className="flex items-center gap-2 text-[14.5px] font-medium text-accent">
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>3D 展馆「{publishedResult.exhibition.title}」已创建成功</span>
              </div>
              <p className="mt-2 mb-0 text-[13px] text-ink-muted">
                共收录 {publishedResult.exhibition.items.length} 件展品。若后续撤回原照片或旅途权限，展馆会实时联动隐藏对应展品。
              </p>
              {shareFullUrl && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={shareFullUrl}
                    aria-label="展馆分享链接"
                    className="tabular-nums-mono min-w-0 flex-1 rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[12px] text-ink"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyTextSafe(shareFullUrl);
                      if (ok) {
                        setCopiedLink(true);
                        setCopyError('');
                      } else {
                        setCopiedLink(false);
                        setCopyError('浏览器未授予剪贴板权限，请手动全选上方输入框复制链接。');
                      }
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3.5 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    {copiedLink ? (
                      <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedLink ? '已复制链接' : '复制链接'}</span>
                  </button>
                  {onOpenExhibition && sharePath && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenExhibition(sharePath);
                      }}
                      className="pill-cta-primary min-h-[34px] px-4 text-[12px]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>立即参观</span>
                    </button>
                  )}
                </div>
              )}
              {copyError && (
                <p role="alert" className="mt-2 mb-0 text-[12px] text-postmark">
                  {copyError}
                </p>
              )}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-hairline bg-paper px-4 py-1.5 text-[12.5px] text-ink"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handlePublish(e)} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-[12px] text-ink-muted">
                展馆标题
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="text-[12px] text-ink-muted">
                展馆副标题 / 策展寄语（可选）
                <input
                  type="text"
                  maxLength={200}
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  placeholder="例如：川西与高原夜空的九帧记忆"
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="text-[12px] text-ink-muted">
                空间主题预设
                <select
                  value={themePreset}
                  onChange={(e) =>
                    setThemePreset(e.target.value as ExhibitionRecord['themePreset'])
                  }
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                >
                  <option value="darkroom">暗房沉静（Darkroom）</option>
                  <option value="gallery-warm">美术馆暖白（Gallery Warm）</option>
                  <option value="cosmos">深空星廊（Cosmos）</option>
                </select>
              </label>
              <label className="text-[12px] text-ink-muted">
                可见范围
                <select
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as UniverseVisibility)}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
                >
                  <option value="public">公开链接可见（Public）</option>
                  <option value="friends">仅好友可见（Friends）</option>
                  <option value="private">仅自己可见草稿（Private）</option>
                </select>
              </label>
            </div>

            {/* Per-item privacy checklist */}
            <div className="rounded-[18px] border border-hairline bg-paper p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2.5">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                  <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>
                    逐件隐私与版权核对清单（已选 {selectedCandidates.length} /{' '}
                    {Math.min(candidates.length, 40)} 件）
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-muted">
                  <MapPinOff className="h-3 w-3" aria-hidden="true" />
                  默认隐藏地点标签，绝不泄露精确 GPS
                </span>
              </div>

              <div className="mt-3 max-h-[300px] space-y-2.5 overflow-y-auto pr-1">
                {candidates.slice(0, 40).map((item) => {
                  const st = itemStates[item.mediaId] ?? {
                    selected: false,
                    story: item.caption,
                    showLocation: false,
                    dominantHex: '#334155',
                    wallIndex: 0,
                  };
                  return (
                    <div
                      key={item.mediaId}
                      className={[
                        'rounded-[14px] border p-2.5 transition-colors',
                        st.selected
                          ? 'border-accent/45 bg-surface'
                          : 'border-hairline bg-page/50 opacity-70',
                      ].join(' ')}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={st.selected}
                          onChange={(e) =>
                            setItemStates((prev) => ({
                              ...prev,
                              [item.mediaId]: { ...st, selected: e.target.checked },
                            }))
                          }
                          aria-label={`选择展品 ${item.title}`}
                          className="mt-1 h-4 w-4 accent-accent"
                        />
                        <img
                          src={item.thumbnailUrl}
                          alt={item.title}
                          className="h-12 w-16 shrink-0 rounded-[8px] object-cover"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-medium text-ink">
                              {item.title}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                              <span className="rounded-full border border-hairline bg-paper px-2 py-0.5">
                                作者：{item.authorLabel || '旅图归档作者'}
                              </span>
                              <span className="rounded-full border border-hairline bg-paper px-2 py-0.5">
                                源可见性：{item.visibilityLabel || '公开旅途'}
                              </span>
                            </div>
                          </div>

                          {st.selected && (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                maxLength={400}
                                value={st.story}
                                onChange={(e) =>
                                  setItemStates((prev) => ({
                                    ...prev,
                                    [item.mediaId]: { ...st, story: e.target.value },
                                  }))
                                }
                                placeholder="展墙作品说明（可选）"
                                aria-label={`${item.title} 展墙说明`}
                                className="min-w-[160px] flex-1 rounded-[8px] border border-hairline bg-paper px-2.5 py-1 text-[12px] text-ink outline-none focus:border-accent"
                              />
                              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink">
                                <input
                                  type="checkbox"
                                  checked={st.showLocation}
                                  onChange={(e) =>
                                    setItemStates((prev) => ({
                                      ...prev,
                                      [item.mediaId]: { ...st, showLocation: e.target.checked },
                                    }))
                                  }
                                  className="accent-accent"
                                />
                                <span>
                                  展示脱敏地区
                                  {item.locationLabel ? `（${item.locationLabel}）` : ''}
                                </span>
                              </label>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {visibility !== 'private' && (
              <label className="flex cursor-pointer items-start gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px] text-ink">
                <input
                  type="checkbox"
                  checked={privacyConfirmed}
                  onChange={(e) => setPrivacyConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-accent"
                />
                <span>
                  我已逐件核对以上选中作品的作者归属、源可见范围与位置显示开关，确认允许生成
                  {visibility === 'friends' ? '仅好友' : '公开'} 3D 展馆分享链接。
                </span>
              </label>
            )}

            {error && (
              <p role="alert" className="m-0 text-[12.5px] text-postmark">
                {error}
              </p>
            )}

            <div className="flex justify-end gap-2.5 border-t border-hairline pt-3.5">
              <button
                type="button"
                onClick={onClose}
                className="rounded-full border border-hairline bg-paper px-4 py-1.5 text-[13px] text-ink-muted hover:text-ink"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="pill-cta-primary min-h-[36px] px-5 text-[13px] disabled:opacity-50"
              >
                {submitting ? '正在校验并发布…' : '确认发布 3D 展馆'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default ExhibitionPublisherDialog;
