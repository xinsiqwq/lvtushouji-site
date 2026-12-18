import { Component, lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Clock,
  Globe,
  Layers,
  Loader2,
  Lock,
  MapPin,
  Sliders,
  X,
} from 'lucide-react';
import type {
  PlanetExhibitKind,
  PlanetExhibitRecord,
  TimeCapsuleRecord,
  UniverseViewPayload,
} from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { ApiClientError, apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { useRouter } from '../../lib/router';
import { CapsuleSatelliteModal } from './CapsuleSatelliteModal';
import { GuestbookStardustBar } from './GuestbookStardustBar';
import { PlanetFallbackView } from './PlanetFallbackView';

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

export interface UniversePublicPageProps {
  slug: string;
}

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

export default function UniversePublicPage({ slug }: UniversePublicPageProps) {
  const { user, openAuthDialog } = useAuth();
  const { navigate } = useRouter();

  const [payload, setPayload] = useState<UniverseViewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState<{ status: number; message: string } | null>(null);

  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => detectWebGLAvailability());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => readReducedMotion());
  const [renderPref, setRenderPref] = useState<RenderPreference>('auto');

  const [selectedExhibit, setSelectedExhibit] = useState<PlanetExhibitRecord | null>(null);
  const [activeCapsule, setActiveCapsule] = useState<TimeCapsuleRecord | null>(null);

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

  const loadPublicPlanet = useCallback(async () => {
    const cleanSlug = slug.trim();
    if (!cleanSlug) {
      setPayload(null);
      setErrorState({ status: 404, message: '星球地址无效' });
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorState(null);
    try {
      const data = await apiJson<UniverseViewPayload>(
        `/api/universe/public/${encodeURIComponent(cleanSlug)}`,
        { cache: 'no-store' },
      );
      setPayload(data);
      setSelectedExhibit((prev) =>
        prev ? data.exhibits.find((e) => e.id === prev.id) ?? null : null,
      );
    } catch (err) {
      setPayload(null);
      if (err instanceof ApiClientError) {
        setErrorState({ status: err.status, message: err.message });
      } else {
        setErrorState({
          status: 500,
          message: err instanceof Error ? err.message : '无法加载该星球',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadPublicPlanet();
  }, [loadPublicPlanet, user?.id]);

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

  if (loading && !payload) {
    return (
      <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
        <CelestialFieldBackdrop variant="workspace" fixed />
        <div className="relative z-10 mx-auto flex min-h-[55vh] max-w-[1200px] items-center justify-center px-4 py-12 text-[14px] text-ink-muted sm:px-6">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          <span>正在跃迁至星球 /u/{slug}……</span>
        </div>
      </div>
    );
  }

  if (errorState || !payload) {
    const isFriendsOnly = errorState?.status === 403;
    return (
      <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
        <CelestialFieldBackdrop variant="admin-login" />
        <section className="account-panel-card relative z-10 w-full max-w-[500px] p-7 shadow-xl sm:p-9">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-hairline bg-paper text-postmark">
            {isFriendsOnly ? (
              <Lock className="h-6 w-6" aria-hidden="true" />
            ) : (
              <Globe className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
          <h1 tabIndex={-1} className="display-h1 mt-4 text-[26px] text-ink sm:text-[30px]">
            {isFriendsOnly ? '该星球仅对好友开放' : '未找到这颗星球'}
          </h1>
          <p className="mt-3 mb-0 text-[14.5px] leading-relaxed text-ink-muted">
            {errorState?.message ||
              (isFriendsOnly
                ? '这颗星球目前设置为仅好友可见。请登录并确认已与星球主人互为站内好友。'
                : '该星球可能尚未公开、短链已更改或暂不存在。')}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            {isFriendsOnly && !user && (
              <button
                type="button"
                onClick={() =>
                  openAuthDialog({
                    tab: 'login',
                    reason: '登录后即可验证好友权限并访问此星球',
                  })
                }
                className="pill-cta-primary"
              >
                登录账号
              </button>
            )}
            {user && (
              <button
                type="button"
                onClick={() => navigate('/universe')}
                className="pill-cta-primary"
              >
                前往我的星球
              </button>
            )}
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
        {/* Public Planet Header */}
        <header className="account-panel-card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 tabIndex={-1} className="display-h1 m-0 text-[24px] text-ink sm:text-[28px]">
                  {payload.planet.displayName} 的星球
                </h1>
                <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  /u/{payload.planet.slug}
                </span>
                <span className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] font-medium text-accent">
                  {payload.viewerRole === 'owner'
                    ? '星球主人'
                    : payload.viewerRole === 'friend'
                      ? '好友访问'
                      : '公开访客'}
                </span>
              </div>
              {payload.planet.bio && (
                <p className="mt-2 mb-0 max-w-[680px] text-[13.5px] leading-relaxed text-ink-muted">
                  {payload.planet.bio}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {payload.viewerRole === 'owner' && (
                <button
                  type="button"
                  onClick={() => navigate('/universe')}
                  className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
                >
                  <Sliders className="h-4 w-4" aria-hidden="true" />
                  <span>进入编辑模式</span>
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
        </header>

        {/* Planet Stage */}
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
                resetKey={`${payload.planet.slug}:${payload.planet.layoutVersion}`}
                onCrash={() => setWebglAvailable(false)}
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
                      <span>正在载入 3D 星球舞台……</span>
                    </div>
                  }
                >
                  <PlanetStage3D
                    planet={payload.planet}
                    exhibits={payload.exhibits}
                    guestbook={payload.guestbook}
                    capsules={payload.capsules}
                    activeExhibitId={selectedExhibit?.id ?? null}
                    allowReducedMotionOverride={renderPref === '3d'}
                    onSelectExhibit={(ex) => setSelectedExhibit(ex)}
                    onSelectCapsule={(cap) => setActiveCapsule(cap)}
                    onWebGLUnavailable={() => setWebglAvailable(false)}
                  />
                </Suspense>
              </PlanetStageBoundary>
            )}
          </div>

          {/* Selected Exhibit Card */}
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

          {/* Orbiting Capsules (visible to participants) */}
          {payload.capsules.length > 0 && (
            <section aria-label="轨道时光胶囊" className="account-panel-card p-5">
              <h2 className="m-0 mb-3 flex items-center gap-2 text-[16px] font-medium text-ink">
                <Clock className="h-4 w-4 text-accent" aria-hidden="true" />
                <span>与你相关的时光胶囊 ({payload.capsules.length})</span>
              </h2>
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
                      <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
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

          {/* Exhibits List */}
          {payload.exhibits.length > 0 && (
            <section aria-label="公开地标展品" className="account-panel-card p-5">
              <h2 className="m-0 mb-3 flex items-center gap-2 text-[16px] font-medium text-ink">
                <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
                <span>星球地标 ({payload.exhibits.length})</span>
              </h2>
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
            canPost={Boolean(user)}
            onRefresh={() => {
              void loadPublicPlanet();
            }}
          />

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
      </div>
    </div>
  );
}
