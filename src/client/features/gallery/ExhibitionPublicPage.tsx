import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Box,
  Grid2x2,
  LogIn,
  MapPin,
  X,
} from 'lucide-react';
import type { ExhibitionItemSpec, ExhibitionRecord } from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { useOverlayDialogA11y } from '../../components/use-dialog-a11y';
import { ApiClientError, apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { logClientEvent } from '../../lib/logger';
import { useRouter } from '../../lib/router';

const LazyExhibition3DView = lazy(() => import('./Exhibition3DView'));

export interface ExhibitionPublicPageProps {
  token: string;
}

function detectWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  const canvas = document.createElement('canvas');
  try {
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function ExhibitionPublicPage({ token }: ExhibitionPublicPageProps) {
  const { navigate } = useRouter();
  const { user, openAuthDialog } = useAuth();
  const [exhibition, setExhibition] = useState<ExhibitionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [webglReady, setWebglReady] = useState(false);
  const [viewMode, setViewMode] = useState<'3d' | 'grid'>('grid');
  const [activePhoto, setActivePhoto] = useState<ExhibitionItemSpec | null>(null);
  const closeActivePhoto = useCallback(() => setActivePhoto(null), []);
  useOverlayDialogA11y(Boolean(activePhoto), closeActivePhoto);

  useEffect(() => {
    const hasWebGL = detectWebGLSupport();
    const reduced = prefersReducedMotion();
    const can3D = hasWebGL && !reduced;
    setWebglReady(can3D);
    setViewMode(can3D ? '3d' : 'grid');
    if (!hasWebGL) {
      logClientEvent('warn', 'gallery', '3D 展馆检测到 WebGL 不可用，已降级为网格模式');
    }
  }, []);

  const loadExhibition = useCallback(async () => {
    setLoading(true);
    setErrorStatus(null);
    setErrorMessage('');
    try {
      const res = await apiJson<{ exhibition: ExhibitionRecord }>(
        `/api/exhibitions/public/${encodeURIComponent(token)}`,
        { cache: 'no-store' },
      );
      setExhibition(res.exhibition ?? null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorStatus(err.status);
        setErrorMessage(err.message);
      } else {
        setErrorStatus(500);
        setErrorMessage('加载 3D 展馆失败，请稍后重试。');
      }
      setExhibition(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadExhibition();
  }, [loadExhibition, user?.id]);

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />

      <div className="relative z-10 mx-auto max-w-[1320px] px-4 py-8 sm:px-6 sm:py-12">
        {loading ? (
          <div className="rounded-[24px] border border-hairline bg-surface p-10 text-center text-[14px] text-ink-muted">
            正在开启 3D 摄影展馆……
          </div>
        ) : errorStatus !== null || !exhibition ? (
          <section
            role="alert"
            className="mx-auto max-w-[560px] rounded-[28px] border border-hairline bg-paper px-6 py-12 text-center shadow-xs sm:px-10"
          >
            <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-postmark/35 bg-surface text-postmark">
              <AlertCircle className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="mt-4 mb-0 text-[22px] font-medium text-ink">
              {errorStatus === 410
                ? '该展馆分享已被撤回'
                : errorStatus === 403
                  ? '该展馆仅对好友开放'
                  : '展馆暂不可访问'}
            </h1>
            <p className="font-editorial-serif mt-3 mb-0 text-[14.5px] leading-relaxed text-ink-muted">
              {errorMessage || '展馆链接无效、未公开或已被策展人撤回。'}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {errorStatus === 403 && !user && (
                <button
                  type="button"
                  onClick={() => openAuthDialog({ reason: '登录好友账号以参观此展馆' })}
                  className="pill-cta-primary min-h-[38px] px-5 text-[13px]"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>登录验证好友身份</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/gallery')}
                className="pill-cta-secondary min-h-[38px] px-5 text-[13px]"
              >
                返回暗房影集
              </button>
            </div>
          </section>
        ) : (
          <>
            <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-hairline pb-5">
              <div>
                <div className="tabular-nums-mono text-[12px] tracking-[0.06em] text-ink-muted">
                  金星 3D 展馆 · {exhibition.items.length} 件在线展品
                </div>
                <h1 tabIndex={-1} className="display-h1 mt-1.5 mb-0 text-[28px] text-ink sm:text-[36px]">
                  {exhibition.title}
                </h1>
                {exhibition.subtitle && (
                  <p className="font-editorial-serif mt-2 mb-0 max-w-[65ch] text-[14.5px] leading-relaxed text-ink-muted">
                    {exhibition.subtitle}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {webglReady && (
                  <button
                    type="button"
                    onClick={() => setViewMode((prev) => (prev === '3d' ? 'grid' : '3d'))}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-[12.5px] font-medium text-ink transition-colors hover:bg-surface-hover"
                  >
                    {viewMode === '3d' ? (
                      <>
                        <Grid2x2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span>切换原比例影集网格</span>
                      </>
                    ) : (
                      <>
                        <Box className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span>进入 3D 展墙漫游</span>
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate('/gallery')}
                  className="pill-cta-secondary min-h-[36px] px-4 text-[12.5px]"
                >
                  返回影集
                </button>
              </div>
            </header>

            {exhibition.items.length === 0 ? (
              <section className="rounded-[24px] border border-hairline bg-paper p-10 text-center">
                <p className="m-0 text-[15px] text-ink">
                  本展馆当前没有可公开展示的展品（原作品可能已被撤回或转为私密）。
                </p>
              </section>
            ) : viewMode === '3d' && webglReady ? (
              <Suspense
                fallback={
                  <div className="rounded-[24px] border border-hairline bg-surface p-10 text-center text-[13.5px] text-ink-muted">
                    正在加载 3D 展馆空间……
                  </div>
                }
              >
                <LazyExhibition3DView
                  exhibition={exhibition}
                  onExitToGallery={() => setViewMode('grid')}
                  onSelectPhoto={(item) => setActivePhoto(item)}
                />
              </Suspense>
            ) : (
              <section aria-label="展馆原比例影集网格" className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {exhibition.items.map((item, idx) => (
                  <figure
                    key={item.mediaId}
                    className="m-0 rounded-[20px] border border-hairline bg-paper p-3.5 shadow-xs"
                  >
                    <div className="tabular-nums-mono mb-2 flex items-center justify-between text-[11.5px] text-ink-muted">
                      <span>展位 #{String(idx + 1).padStart(2, '0')}</span>
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full border border-hairline"
                        style={{ backgroundColor: item.dominantHex || '#334155' }}
                        aria-hidden="true"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setActivePhoto(item)}
                      className="block w-full cursor-pointer overflow-hidden rounded-[8px] border-0 bg-surface/50 p-0 text-left"
                    >
                      <img
                        src={item.thumbnailUrl || item.previewUrl || `/api/files/${item.mediaId}?variant=thumbnail`}
                        alt={item.title || `展品 ${idx + 1}`}
                        width={item.width || undefined}
                        height={item.height || undefined}
                        loading="lazy"
                        className="block h-auto w-full rounded-[6px]"
                      />
                    </button>
                    <figcaption className="mt-3">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[14.5px] font-medium text-ink">
                          {item.title || `展品 ${idx + 1}`}
                        </span>
                        {item.showLocation && item.locationLabel && (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-muted">
                            <MapPin className="h-3 w-3 text-postmark" aria-hidden="true" />
                            <span>{item.locationLabel}</span>
                          </span>
                        )}
                      </div>
                      {item.story && (
                        <p className="font-editorial-serif mt-1.5 mb-0 text-[13.5px] leading-relaxed text-ink-muted">
                          {item.story}
                        </p>
                      )}
                    </figcaption>
                  </figure>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      {/* Selected Photo Detail Modal */}
      {activePhoto && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activePhoto.title || '展品详情'}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActivePhoto(null);
          }}
        >
          <div className="relative max-h-[92dvh] max-w-[92vw]">
            <button
              type="button"
              onClick={() => setActivePhoto(null)}
              aria-label="关闭展品预览"
              className="absolute top-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/80"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <img
              src={activePhoto.previewUrl || `/api/files/${activePhoto.mediaId}?variant=preview`}
              alt={activePhoto.title || '展品原片'}
              className="max-h-[82dvh] max-w-[90vw] rounded-[12px] object-contain"
            />
            <div className="mt-2.5 text-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] font-medium">{activePhoto.title}</span>
                {activePhoto.showLocation && activePhoto.locationLabel && (
                  <span className="text-[12px] text-white/75">{activePhoto.locationLabel}</span>
                )}
              </div>
              {activePhoto.story && (
                <p className="mt-1 mb-0 max-w-[72ch] text-[13px] text-white/80">
                  {activePhoto.story}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ExhibitionPublicPage;
