import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  Calendar,
  Camera,
  Columns2,
  Compass,
  Globe2,
  MapPin,
  Mountain,
  Route,
  Stamp,
} from 'lucide-react';
import type { TravelPassportSummary } from '../../../shared/v70-contracts';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { apiJson } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { RevisitCompareDrawer, type RevisitCompareItem } from './RevisitCompareDrawer';

export function TravelPassportView() {
  const { navigate } = useRouter();
  const [summary, setSummary] = useState<TravelPassportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeRevisit, setActiveRevisit] = useState<RevisitCompareItem | null>(null);

  const loadPassport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiJson<TravelPassportSummary>('/api/passport', { cache: 'no-store' });
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载旅行护照数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPassport();
  }, [loadPassport]);

  const handleSpaLink = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    navigate(href);
  };

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <CelestialFieldBackdrop variant="workspace" fixed />

      <div className="relative z-10 mx-auto max-w-[1280px] px-4 py-8 sm:px-6 sm:py-12">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-hairline pb-5">
          <div>
            <div className="tabular-nums-mono text-[12px] tracking-[0.08em] text-ink-muted">
              地球档案 · Travel Passport
            </div>
            <h1 tabIndex={-1} className="display-h1 mt-2 mb-0 text-[30px] text-ink sm:text-[38px]">
              旅行护照
            </h1>
            <p className="font-editorial-serif mt-2.5 mb-0 max-w-[60ch] text-[14.5px] leading-relaxed text-ink-muted">
              以真实旅图站点聚合跨年里程、地域足迹印章与同地历年复拍对照，所有统计严格源自可核验档案。
            </p>
          </div>
          <a
            href="/atlas"
            onClick={handleSpaLink('/atlas')}
            className="pill-cta-secondary min-h-[38px] px-4 text-[13px] no-underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>返回旅图志</span>
          </a>
        </header>

        {error && (
          <div
            role="alert"
            className="mt-6 rounded-[20px] border border-postmark/40 bg-surface p-5 text-[13.5px] text-postmark"
          >
            <p className="m-0">{error}</p>
            <button
              type="button"
              onClick={() => void loadPassport()}
              className="pill-cta-secondary mt-3 min-h-[34px] px-4 text-[12.5px]"
            >
              重新加载
            </button>
          </div>
        )}

        {loading && !summary ? (
          <div className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="h-28 rounded-[20px] border border-hairline bg-surface" />
            ))}
          </div>
        ) : summary ? (
          <div className="mt-7 space-y-8">
            {/* Core Metrics */}
            <section aria-label="旅行护照核心统计" className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Globe2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>归档旅程</span>
                </div>
                <div className="tabular-nums-mono mt-2 text-[24px] font-semibold text-ink">
                  {summary.totalJourneys}
                </div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">
                  停驻 {summary.totalStops} 站
                </div>
              </div>

              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Route className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>跨越总里程</span>
                </div>
                <div className="tabular-nums-mono mt-2 text-[24px] font-semibold text-ink">
                  {summary.totalDistanceKm.toLocaleString('en-US')}
                </div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">km（大圆航迹）</div>
              </div>

              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Calendar className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>旅行天数</span>
                </div>
                <div className="tabular-nums-mono mt-2 text-[24px] font-semibold text-ink">
                  {summary.totalTravelDays}
                </div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">去重累计天</div>
              </div>

              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Camera className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>收录影像</span>
                </div>
                <div className="tabular-nums-mono mt-2 text-[24px] font-semibold text-ink">
                  {summary.totalPhotos}
                </div>
                <div className="mt-0.5 text-[11.5px] text-ink-muted">旅途原片档案</div>
              </div>

              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Compass className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                  <span>最远抵达</span>
                </div>
                <div className="tabular-nums-mono mt-2 text-[22px] font-semibold text-ink">
                  {summary.farthestStopName
                    ? `${summary.farthestDistanceKm.toLocaleString('en-US')} km`
                    : '—'}
                </div>
                <div className="mt-0.5 truncate text-[11.5px] text-ink-muted">
                  {summary.farthestStopName || '待记录两处以上坐标'}
                </div>
              </div>

              <div className="rounded-[20px] border border-hairline bg-paper p-4">
                <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                  <Mountain className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>最高海拔</span>
                </div>
                {summary.highestElevationM === null ? (
                  <>
                    <div className="mt-2 text-[17px] font-medium text-ink-muted">
                      暂无海拔数据
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-ink-muted">
                      仅展示真实海拔源
                    </div>
                  </>
                ) : (
                  <>
                    <div className="tabular-nums-mono mt-2 text-[22px] font-semibold text-ink">
                      {summary.highestElevationM.toLocaleString('en-US')} m
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-ink-muted">
                      {summary.highestElevationStopName || '已验证高度'}
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* Regions Footprint */}
            <section
              aria-label="地域足迹分布"
              className="rounded-[24px] border border-hairline bg-surface/90 p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline pb-3">
                <div className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 text-postmark" aria-hidden="true" />
                  <h2 className="m-0 text-[16px] font-medium text-ink">走过的地域</h2>
                </div>
                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                  共 {summary.regions.length} 个地域
                </span>
              </div>
              {summary.regions.length === 0 ? (
                <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                  暂未标注地域信息，在旅图站点补充地区名后会自动点亮此处。
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {summary.regions.map((reg) => (
                    <div
                      key={reg.name}
                      className="rounded-[16px] border border-hairline bg-paper px-4 py-3"
                    >
                      <div className="text-[14.5px] font-medium text-ink">{reg.name}</div>
                      <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                        {reg.journeyCount} 段旅程 · {reg.stopCount} 处停驻
                      </div>
                      {reg.firstVisited && (
                        <div className="tabular-nums-mono mt-1 text-[11px] text-postmark">
                          初访 {reg.firstVisited.slice(0, 10)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* City Stamps Wall */}
            <section
              aria-label="城市与站点护照印章"
              className="rounded-[24px] border border-hairline bg-surface/90 p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline pb-3">
                <div className="flex items-center gap-2">
                  <Stamp className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[16px] font-medium text-ink">护照印章墙</h2>
                </div>
                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                  {summary.cityStamps.length} 枚印章
                </span>
              </div>
              {summary.cityStamps.length === 0 ? (
                <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                  暂无带坐标的停驻印章。
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {summary.cityStamps.map((stamp, idx) => (
                    <a
                      key={`${stamp.journeyId}-${stamp.name}-${idx}`}
                      href={`/atlas?journey=${encodeURIComponent(stamp.journeyId)}`}
                      onClick={handleSpaLink(`/atlas?journey=${encodeURIComponent(stamp.journeyId)}`)}
                      className="group flex flex-col justify-between rounded-[16px] border border-dashed border-hairline-strong bg-paper px-4 py-3.5 no-underline transition-colors hover:border-postmark/60 hover:bg-surface-hover"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[14px] font-medium text-ink group-hover:text-accent">
                          {stamp.name}
                        </span>
                        <span className="tabular-nums-mono shrink-0 rounded-full border border-postmark/35 px-2 py-0.5 text-[10.5px] text-postmark">
                          {stamp.date.slice(0, 10)}
                        </span>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-ink-muted">
                        <span className="truncate">{stamp.region || '旅途坐标'}</span>
                        <span className="tabular-nums-mono shrink-0">
                          {stamp.lat.toFixed(2)}°, {stamp.lng.toFixed(2)}°
                        </span>
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </section>

            {/* Revisit Comparison Links */}
            <section
              aria-label="同地历年复拍对照"
              className="rounded-[24px] border border-hairline bg-surface/90 p-5 sm:p-6"
            >
              <div className="flex items-center justify-between gap-2 border-b border-hairline pb-3">
                <div className="flex items-center gap-2">
                  <Columns2 className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2 className="m-0 text-[16px] font-medium text-ink">历年复拍对照</h2>
                </div>
                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                  {summary.revisits.length} 组对照
                </span>
              </div>
              {summary.revisits.length === 0 ? (
                <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                  暂未建立同地历年复拍关联，可在旅图志中为同一站点关联两帧跨年摄影作品。
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                  {summary.revisits.map((rev) => (
                    <button
                      key={rev.linkId}
                      type="button"
                      onClick={() =>
                        setActiveRevisit({
                          linkId: rev.linkId,
                          stopName: rev.stopName || '同地复拍对照',
                          beforeUrl: rev.beforePreview,
                          afterUrl: rev.afterPreview,
                          beforeLabel: rev.beforeDate ? `旧影 · ${rev.beforeDate.slice(0, 10)}` : '旧影',
                          afterLabel: rev.afterDate ? `复拍 · ${rev.afterDate.slice(0, 10)}` : '复拍',
                          note: rev.note,
                        })
                      }
                      className="rounded-[18px] border border-hairline bg-paper p-3.5 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      <div className="grid grid-cols-2 gap-2">
                        <img
                          src={rev.beforePreview}
                          alt={`${rev.stopName} 旧影`}
                          loading="lazy"
                          className="aspect-[4/3] w-full rounded-[10px] object-cover"
                        />
                        <img
                          src={rev.afterPreview}
                          alt={`${rev.stopName} 复拍`}
                          loading="lazy"
                          className="aspect-[4/3] w-full rounded-[10px] object-cover"
                        />
                      </div>
                      <div className="mt-3 flex items-baseline justify-between gap-2">
                        <span className="text-[14px] font-medium text-ink">
                          {rev.stopName || '同地复拍'}
                        </span>
                        <span className="tabular-nums-mono text-[11.5px] text-postmark">
                          {(rev.beforeDate || '').slice(0, 10) || '旧影'} →{' '}
                          {(rev.afterDate || '').slice(0, 10) || '复拍'}
                        </span>
                      </div>
                      {rev.note && (
                        <p className="mt-1 mb-0 line-clamp-2 text-[12.5px] text-ink-muted">
                          {rev.note}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </div>

      <RevisitCompareDrawer
        open={activeRevisit !== null}
        onClose={() => setActiveRevisit(null)}
        item={activeRevisit}
      />
    </div>
  );
}

export default TravelPassportView;
