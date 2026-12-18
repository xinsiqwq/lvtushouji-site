import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  CalendarHeart,
  Check,
  Clock,
  Copy,
  Eye,
  Globe,
  Layers,
  Loader2,
  MapPin,
  RefreshCw,
  Sliders,
  Stamp,
  UserCheck,
  UserRound,
  X,
} from 'lucide-react';
import type {
  PlanetExhibitKind,
  PlanetExhibitRecord,
  TimeCapsuleRecord,
  UniverseViewPayload,
} from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { logClientEvent } from '../../lib/logger';
import { useRouter } from '../../lib/router';
import { CapsuleSatelliteModal } from './CapsuleSatelliteModal';
import { GuestbookStardustBar } from './GuestbookStardustBar';
import { PlanetFallbackView } from './PlanetFallbackView';
import { UniverseEditorDrawer } from './UniverseEditorDrawer';

// Strictly lazy-load Track B's 3D Planet stage so OGL never enters the initial bundle
const PlanetStage3D = lazy(() => import('./PlanetStage3D'));

class PlanetStageBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; resetKey?: string; onCrash?: () => void },
  { crashed: boolean }
> {
  state = { crashed: false };

  static getDerivedStateFromError() {
    return { crashed: true };
  }

  componentDidCatch() {
    this.props.onCrash?.();
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.crashed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ crashed: false });
    }
  }

  render() {
    return this.state.crashed ? this.props.fallback : this.props.children;
  }
}

type PreviewRole = null | 'friend' | 'visitor';
type RenderPreference = 'auto' | '3d' | 'fallback';

function detectWebGLAvailability(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    if (!gl) return false;
    const ext = (gl as WebGLRenderingContext).getExtension?.('WEBGL_lose_context');
    ext?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function visibilityLabel(v: 'private' | 'friends' | 'public'): string {
  switch (v) {
    case 'public':
      return '公开星球';
    case 'friends':
      return '好友可见';
    default:
      return '私密星球';
  }
}

function exhibitKindLabel(kind: PlanetExhibitKind): string {
  switch (kind) {
    case 'journey':
      return '旅途';
    case 'media':
      return '影像';
    case 'sky_log':
      return '观星日志';
    case 'arcade_honor':
      return '游乐荣誉';
    case 'achievement':
      return '全站成就';
    default:
      return kind;
  }
}

export default function UniversePage() {
  const { user, loading: authLoading, openAuthDialog } = useAuth();
  const { navigate } = useRouter();

  const [payload, setPayload] = useState<UniverseViewPayload | null>(null);
  const [ownerSlug, setOwnerSlug] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [previewMode, setPreviewMode] = useState<PreviewRole>(null);
  const [anniversaryDismissed, setAnniversaryDismissed] = useState(false);

  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => detectWebGLAvailability());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => readReducedMotion());
  const [renderPref, setRenderPref] = useState<RenderPreference>('auto');

  const [editorOpen, setEditorOpen] = useState(false);
  const [pinPickingExhibitId, setPinPickingExhibitId] = useState<string | null>(null);
  const [pickedPinCoords, setPickedPinCoords] = useState<{
    planetLat: number;
    planetLon: number;
  } | null>(null);

  const [selectedExhibit, setSelectedExhibit] = useState<PlanetExhibitRecord | null>(null);
  const [activeCapsule, setActiveCapsule] = useState<TimeCapsuleRecord | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    setReducedMotion(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const loadUniverse = useCallback(
    async (mode: PreviewRole = previewMode, slugOverride?: string) => {
      if (!user) {
        setPayload(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setErrorMsg('');
      try {
        let nextPayload: UniverseViewPayload;
        if (mode === null) {
          nextPayload = await apiJson<UniverseViewPayload>('/api/universe/me', {
            cache: 'no-store',
          });
          setOwnerSlug(nextPayload.planet.slug);
        } else {
          const targetSlug = slugOverride || ownerSlug || payload?.planet.slug;
          if (!targetSlug) {
            const base = await apiJson<UniverseViewPayload>('/api/universe/me', {
              cache: 'no-store',
            });
            setOwnerSlug(base.planet.slug);
            nextPayload = await apiJson<UniverseViewPayload>(
              `/api/universe/public/${encodeURIComponent(base.planet.slug)}?as=${mode}`,
              { cache: 'no-store' },
            );
          } else {
            nextPayload = await apiJson<UniverseViewPayload>(
              `/api/universe/public/${encodeURIComponent(targetSlug)}?as=${mode}`,
              { cache: 'no-store' },
            );
          }
        }
        setPayload(nextPayload);
        setSelectedExhibit((prev) =>
          prev ? nextPayload.exhibits.find((e) => e.id === prev.id) ?? null : null,
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '加载私人星球失败');
      } finally {
        setLoading(false);
      }
    },
    [ownerSlug, payload?.planet.slug, previewMode, user],
  );

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setPayload(null);
      setLoading(false);
      return;
    }
    void loadUniverse(previewMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user?.id, previewMode]);

  const handleOpenCapsule = useCallback(async (capsuleId: string): Promise<TimeCapsuleRecord> => {
    const res = await apiJson<{ capsule: TimeCapsuleRecord }>(
      `/api/capsules/${encodeURIComponent(capsuleId)}/open`,
      { method: 'POST' },
    );
    setPayload((prev) =>
      prev
        ? {
            ...prev,
            capsules: prev.capsules.map((c) => (c.id === res.capsule.id ? res.capsule : c)),
          }
        : prev,
    );
    setActiveCapsule(res.capsule);
    return res.capsule;
  }, []);

  const handleCopyShareUrl = async () => {
    if (!payload) return;
    const url =
      typeof window !== 'undefined'
        ? `${window.location.origin}/u/${encodeURIComponent(payload.planet.slug)}`
        : `/u/${encodeURIComponent(payload.planet.slug)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setErrorMsg('无法写入剪贴板，请手动复制分享链接。');
    }
  };

  if (authLoading) {
    return (
      <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
        <CelestialFieldBackdrop variant="workspace" fixed />
        <div className="relative z-10 mx-auto max-w-[1200px] px-4 py-12 text-[14px] text-ink-muted sm:px-6">
          正在同步你的私人星际坐标……
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
        <CelestialFieldBackdrop variant="admin-login" />
        <section className="account-panel-card relative z-10 w-full max-w-[520px] p-7 shadow-xl sm:p-9">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-hairline bg-paper text-accent">
            <Globe className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 tabIndex={-1} className="display-h1 mt-4 text-[28px] text-ink sm:text-[32px]">
            我的私人星球
          </h1>
          <p className="mt-3 mb-0 text-[15px] leading-relaxed text-ink-muted">
            登录后即可拥有一颗由种子参数生成的 3D 私人星球，把旅途足迹、摄影成片、观星日志与沙暴荣誉收进轨道地标，或向未来的自己与好友封存时光胶囊。
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() =>
                openAuthDialog({
                  tab: 'login',
                  reason: '登录账号以开启并编辑你的私人星球',
                })
              }
              className="pill-cta-primary"
            >
              登录开启星球
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="pill-cta-secondary"
            >
              返回首页
            </button>
          </div>
        </section>
      </div>
    );
  }

  const fallbackReason: 'no-webgl' | 'reduced-motion' | 'manual' | null = !webglAvailable
    ? 'no-webgl'
    : renderPref === 'fallback'
      ? 'manual'
      : renderPref === 'auto' && reducedMotion
        ? 'reduced-motion'
        : null;

  const useFallbackView = fallbackReason !== null;

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <div className="pointer-events-none fixed inset-x-0 top-[var(--nav-height)] bottom-0 z-0 overflow-hidden">
        <CelestialFieldBackdrop variant="admin-workspace" />
      </div>

      <div className="relative z-10 mx-auto max-w-[1200px] px-4 py-7 sm:px-6">
        {/* Top Bar */}
        <header className="account-panel-card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 tabIndex={-1} className="display-h1 m-0 text-[24px] text-ink sm:text-[28px]">
                  {payload ? `${payload.planet.displayName} 的星球` : '我的星球'}
                </h1>
                {payload && (
                  <span className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] font-medium text-accent">
                    {visibilityLabel(payload.planet.visibility)}
                  </span>
                )}
                {payload && (
                  <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                    /u/{payload.planet.slug} · 种子 #{payload.planet.seed}
                  </span>
                )}
              </div>
              {payload?.planet.bio && (
                <p className="mt-2 mb-0 max-w-[680px] text-[13.5px] leading-relaxed text-ink-muted">
                  {payload.planet.bio}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {previewMode === null && payload && (
                <button
                  type="button"
                  onClick={() => setEditorOpen(true)}
                  className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
                >
                  <Sliders className="h-4 w-4" aria-hidden="true" />
                  <span>编辑星球与胶囊</span>
                </button>
              )}

              {payload && (
                <button
                  type="button"
                  onClick={() => void handleCopyShareUrl()}
                  className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>已复制公开链接</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>复制星球链接</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                disabled={!webglAvailable}
                title={
                  !webglAvailable
                    ? '当前设备不支持 WebGL，已自动启用静态星图模式'
                    : undefined
                }
                onClick={() =>
                  setRenderPref((prev) => {
                    if (useFallbackView) return '3d';
                    return prev === 'fallback' ? '3d' : 'fallback';
                  })
                }
                className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px] disabled:opacity-50"
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{useFallbackView ? '切换 3D 星球' : '切换静态星图'}</span>
              </button>
            </div>
          </div>

          {/* Owner Viewpoint Preview Switcher + Quick Links */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="视角预览切换">
              <button
                type="button"
                aria-pressed={previewMode === null}
                onClick={() => setPreviewMode(null)}
                className={[
                  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors',
                  previewMode === null
                    ? 'border-transparent bg-cta-bg text-cta-text'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>主人视角</span>
              </button>
              <button
                type="button"
                aria-pressed={previewMode === 'friend'}
                onClick={() => {
                  setEditorOpen(false);
                  setPinPickingExhibitId(null);
                  setPreviewMode('friend');
                }}
                className={[
                  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors',
                  previewMode === 'friend'
                    ? 'border-transparent bg-cta-bg text-cta-text'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>以好友视角预览</span>
              </button>
              <button
                type="button"
                aria-pressed={previewMode === 'visitor'}
                onClick={() => {
                  setEditorOpen(false);
                  setPinPickingExhibitId(null);
                  setPreviewMode('visitor');
                }}
                className={[
                  'inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors',
                  previewMode === 'visitor'
                    ? 'border-transparent bg-cta-bg text-cta-text'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>以访客视角预览</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => navigate('/passport')}
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink-muted hover:text-ink"
              >
                <Stamp className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>旅行护照</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/yearbook')}
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink-muted hover:text-ink"
              >
                <BookOpen className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>年度回忆</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/account')}
                className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-ink-muted hover:text-ink"
              >
                <span>返回个人中心</span>
              </button>
            </div>
          </div>
        </header>

        {/* Preview Mode Banner */}
        {previewMode !== null && (
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-accent/40 bg-surface px-4 py-3 text-[13px] text-ink"
          >
            <span>
              当前正处于<strong>{previewMode === 'friend' ? '好友视角预览' : '访客视角预览'}</strong>
              （服务端已实时过滤隐藏展品与精确坐标，私密胶囊已屏蔽）。
            </span>
            <button
              type="button"
              onClick={() => setPreviewMode(null)}
              className="shrink-0 rounded-full bg-cta-bg px-3 py-1 text-[12px] font-medium text-cta-text"
            >
              退出预览
            </button>
          </div>
        )}

        {/* Interactive Pin Pick Banner */}
        {pinPickingExhibitId && (
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-accent/45 bg-surface px-4 py-3 text-[13px] text-ink"
          >
            <span>请在下方 3D 星球表面点击目标位置，以更新该展品的经纬坐标。</span>
            <button
              type="button"
              onClick={() => {
                setPinPickingExhibitId(null);
                setEditorOpen(true);
              }}
              className="shrink-0 rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink"
            >
              取消选点
            </button>
          </div>
        )}

        {/* Registration Anniversary Banner */}
        {payload?.anniversaryBanner && !anniversaryDismissed && (
          <section
            aria-label="注册周年纪念"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-accent/40 bg-surface p-4"
          >
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-accent/35 bg-paper text-accent">
                <CalendarHeart className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <div>
                <div className="text-[14px] font-medium text-ink">
                  第 {payload.anniversaryBanner.years} 周年星历纪念
                </div>
                <p className="mt-0.5 mb-0 text-[13px] text-ink-muted">
                  {payload.anniversaryBanner.message}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAnniversaryDismissed(true)}
              aria-label="收起周年纪念横幅"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </section>
        )}

        {/* Error banner */}
        {errorMsg && (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-postmark/35 bg-surface px-4 py-3 text-[13px] text-postmark"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => void loadUniverse(previewMode)}
              className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>重试</span>
            </button>
          </div>
        )}

        {/* Main Planet Stage / Fallback View */}
        {loading && !payload ? (
          <div className="mt-5 flex min-h-[360px] items-center justify-center rounded-[22px] border border-hairline bg-surface/85 text-[14px] text-ink-muted">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            <span>正在载入星球轨道与展品……</span>
          </div>
        ) : (
          payload && (
            <div className="mt-5 space-y-5">
              <div className="overflow-hidden rounded-[22px] border border-hairline bg-surface">
                {useFallbackView ? (
                  <PlanetFallbackView
                    planet={payload.planet}
                    exhibits={payload.exhibits}
                    guestbook={payload.guestbook}
                    capsules={payload.capsules}
                    activeExhibitId={selectedExhibit?.id ?? null}
                    reason={fallbackReason ?? 'manual'}
                    onSelectExhibit={(ex) => setSelectedExhibit(ex)}
                    onSelectCapsule={(cap) => setActiveCapsule(cap)}
                  />
                ) : (
                  <PlanetStageBoundary
                    resetKey={`${payload.planet.slug}:${payload.planet.layoutVersion}:${previewMode ?? 'owner'}`}
                    onCrash={() => {
                      logClientEvent('error', 'universe', '3D 星球舞台渲染崩溃，已降级静态星图', {
                        meta: { slug: payload.planet.slug },
                      });
                      setWebglAvailable(false);
                    }}
                    fallback={
                      <PlanetFallbackView
                        planet={payload.planet}
                        exhibits={payload.exhibits}
                        guestbook={payload.guestbook}
                        capsules={payload.capsules}
                        activeExhibitId={selectedExhibit?.id ?? null}
                        reason="no-webgl"
                        onSelectExhibit={(ex) => setSelectedExhibit(ex)}
                        onSelectCapsule={(cap) => setActiveCapsule(cap)}
                      />
                    }
                  >
                    <Suspense
                      fallback={
                        <div className="flex min-h-[420px] items-center justify-center text-[13.5px] text-ink-muted">
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                          <span>正在初始化 3D 星球舞台……</span>
                        </div>
                      }
                    >
                      <PlanetStage3D
                        planet={payload.planet}
                        exhibits={payload.exhibits}
                        guestbook={payload.guestbook}
                        capsules={payload.capsules}
                        activeExhibitId={selectedExhibit?.id ?? null}
                        interactivePinMode={Boolean(pinPickingExhibitId)}
                        allowReducedMotionOverride={renderPref === '3d'}
                        onSelectExhibit={(ex) => setSelectedExhibit(ex)}
                        onSelectCapsule={(cap) => setActiveCapsule(cap)}
                        onPlacePin={(coords) => {
                          if (!pinPickingExhibitId) return;
                          setPickedPinCoords(coords);
                          setPinPickingExhibitId(null);
                          setEditorOpen(true);
                        }}
                        onWebGLUnavailable={() => setWebglAvailable(false)}
                      />
                    </Suspense>
                  </PlanetStageBoundary>
                )}
              </div>

              {/* Selected Exhibit Inspector Card */}
              {selectedExhibit && (
                <section
                  aria-label="选中展品详情"
                  className="account-panel-card flex flex-wrap items-start justify-between gap-4 p-5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    {selectedExhibit.previewUrl && (
                      <img
                        src={selectedExhibit.previewUrl}
                        alt={selectedExhibit.label}
                        className="h-20 w-28 shrink-0 rounded-[12px] border border-hairline object-cover"
                        loading="lazy"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11px] font-medium text-accent">
                          {exhibitKindLabel(selectedExhibit.sourceKind)}
                        </span>
                        <h2 className="m-0 text-[16.5px] font-medium text-ink">
                          {selectedExhibit.label}
                        </h2>
                        {!selectedExhibit.available && (
                          <span className="rounded-full bg-postmark/15 px-2 py-0.5 text-[11px] text-postmark">
                            原素材已不可用
                          </span>
                        )}
                      </div>
                      {selectedExhibit.metaSummary && (
                        <p className="mt-1.5 mb-0 text-[13px] text-ink-muted">
                          {selectedExhibit.metaSummary}
                        </p>
                      )}
                      {selectedExhibit.note && (
                        <p className="mt-1.5 mb-0 text-[13px] text-ink">{selectedExhibit.note}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {selectedExhibit.href && selectedExhibit.available && (
                      <button
                        type="button"
                        onClick={() => navigate(selectedExhibit.href!)}
                        className="pill-cta-primary min-h-[36px] px-4 text-[12.5px]"
                      >
                        前往查看 →
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedExhibit(null)}
                      aria-label="关闭展品卡片"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </section>
              )}

              {/* Orbiting Capsules Quick List */}
              {payload.capsules.length > 0 && (
                <section aria-label="轨道时光胶囊" className="account-panel-card p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="m-0 flex items-center gap-2 text-[16px] font-medium text-ink">
                      <Clock className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>轨道时光胶囊 ({payload.capsules.length})</span>
                    </h2>
                    {previewMode === null && (
                      <button
                        type="button"
                        onClick={() => setEditorOpen(true)}
                        className="text-[12.5px] font-medium text-accent hover:underline"
                      >
                        封存新胶囊 →
                      </button>
                    )}
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {payload.capsules.map((cap) => (
                      <button
                        key={cap.id}
                        type="button"
                        onClick={() => setActiveCapsule(cap)}
                        className="flex flex-col justify-between rounded-[14px] border border-hairline bg-paper p-3.5 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13.5px] font-medium text-ink">
                            {cap.title}
                          </span>
                          <span
                            className={[
                              'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                              cap.canOpenNow
                                ? 'bg-accent/15 text-accent'
                                : 'bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            {cap.status === 'opened'
                              ? '已开启'
                              : cap.canOpenNow
                                ? '可开启'
                                : '封存中'}
                          </span>
                        </div>
                        <div className="tabular-nums-mono mt-1.5 text-[11.5px] text-ink-muted">
                          {cap.senderName} → {cap.recipientName}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Exhibits Directory Summary (Keyboard-friendly quick index) */}
              {payload.exhibits.length > 0 && (
                <section aria-label="星球地标目录" className="account-panel-card p-5">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="m-0 flex items-center gap-2 text-[16px] font-medium text-ink">
                      <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>星球地标展品 ({payload.exhibits.length})</span>
                    </h2>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {payload.exhibits.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={() => setSelectedExhibit(ex)}
                        className={[
                          'flex items-start justify-between gap-2 rounded-[14px] border p-3 text-left transition-colors',
                          selectedExhibit?.id === ex.id
                            ? 'border-accent bg-surface-hover'
                            : 'border-hairline bg-paper hover:border-hairline-strong hover:bg-surface-hover',
                        ].join(' ')}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-surface px-1.5 py-0.5 text-[10.5px] text-accent">
                              {exhibitKindLabel(ex.sourceKind)}
                            </span>
                            <span className="truncate text-[13px] font-medium text-ink">
                              {ex.label}
                            </span>
                          </div>
                          {ex.metaSummary && (
                            <p className="mt-1 mb-0 truncate text-[11.5px] text-ink-muted">
                              {ex.metaSummary}
                            </p>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Guestbook Stardust Bar (Track B) */}
              <GuestbookStardustBar
                planetSlug={payload.planet.slug}
                planetUserId={payload.planet.userId}
                entries={payload.guestbook}
                viewerRole={payload.viewerRole}
                canPost={Boolean(user) && previewMode === null}
                onRefresh={() => {
                  void loadUniverse(previewMode);
                }}
              />

              {/* Owner Editor Drawer */}
              {previewMode === null && (
                <UniverseEditorDrawer
                  open={editorOpen}
                  onClose={() => setEditorOpen(false)}
                  planet={payload.planet}
                  exhibits={payload.exhibits}
                  capsules={payload.capsules}
                  currentUserId={user.id}
                  pickedPinCoords={pickedPinCoords}
                  onClearPickedPin={() => setPickedPinCoords(null)}
                  onRequestPinPick={(exId) => {
                    setPinPickingExhibitId(exId);
                    setEditorOpen(false);
                  }}
                  onUpdated={() => loadUniverse(null)}
                />
              )}

              {/* Capsule Satellite Modal (Track B) */}
              <CapsuleSatelliteModal
                capsule={activeCapsule}
                open={Boolean(activeCapsule)}
                onClose={() => setActiveCapsule(null)}
                onOpenCapsule={handleOpenCapsule}
                onNavigateRef={(href) => {
                  setActiveCapsule(null);
                  navigate(href);
                }}
              />
            </div>
          )
        )}
      </div>
    </div>
  );
}
