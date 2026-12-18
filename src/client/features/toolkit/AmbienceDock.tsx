import { useState, type MouseEvent } from 'react';
import { ArrowUpRight, Minimize2, Pause, Play, Volume2, X } from 'lucide-react';
import { useRouter } from '../../lib/router';
import {
  formatCountdown,
  getActiveTrackLabels,
  MODE_LABELS,
  pauseAudio,
  pauseTimer,
  resetTimer,
  setTrackVolume,
  toggleTrack,
  type AmbienceTrackId,
  startTimer,
  stopAll,
  togglePlayAll,
  useAmbienceState,
} from './ambience-audio';

type Station = { name: string; mix: Partial<Record<AmbienceTrackId, number>> };
const STATIONS: Station[] = [
  { name: '天王星 · 极光夜航', mix: { wind: 0.42, brown: 0.21 } },
  { name: '金星 · 云海电波', mix: { rain: 0.45, wind: 0.16 } },
  { name: '火星 · 远征营地', mix: { fire: 0.49, brown: 0.17 } },
];
const SPECIALS: Record<string, Station> = {
  '4-12': { name: '航天日 · 东方一号', mix: { fire: 0.25, wind: 0.32, brown: 0.45 } },
  '7-21': { name: '月面足迹 · 静海', mix: { brown: 0.26, wind: 0.08 } },
  '12-14': { name: '双子座 · 流星夜', mix: { rain: 0.21, fire: 0.23, wind: 0.17 } },
};

function stationsToday() {
  const day = new Date();
  const special = SPECIALS[`${day.getMonth() + 1}-${day.getDate()}`];
  return special ? [special, ...STATIONS] : STATIONS;
}

function isStation(station: Station, state: ReturnType<typeof useAmbienceState>) {
  return (Object.keys(state.tracks) as AmbienceTrackId[]).every((id) =>
    station.mix[id] === undefined ? !state.tracks[id].enabled :
      state.tracks[id].enabled && state.tracks[id].volume === station.mix[id],
  );
}

// The existing player owns the sole audio graph and persistent dock. Never start it on mount.
export function RadioTuner() {
  const state = useAmbienceState();
  const [index, setIndex] = useState(0);
  const stations = stationsToday();
  const station = stations[index] ?? stations[0];
  const playing = state.isPlaying && isStation(station, state);
  const toggle = () => {
    if (playing) {
      pauseAudio();
      return;
    }
    stopAll();
    for (const [id, volume] of Object.entries(station.mix)) {
      setTrackVolume(id as AmbienceTrackId, volume);
      toggleTrack(id as AmbienceTrackId);
    }
  };
  return (
    <section aria-label="星际电台" className="mt-5 flex flex-wrap items-center gap-2 border-t border-hairline pt-4 text-[13px]">
      <div className="mr-auto">
        <h3 className="m-0 text-sm font-medium">星际电台{stations.length > STATIONS.length ? ' · 今日限定' : ''}</h3>
        <p className="m-0 mt-1 text-xs text-ink-muted">本地合成环境音 · 播放会切换专注台混音</p>
      </div>
      <select aria-label="选择电台" className="min-h-10 max-w-full rounded-xl border border-hairline bg-paper px-3"
        value={index} onChange={(e) => setIndex(Number(e.target.value))}>
        {stations.map((entry, i) => <option value={i} key={entry.name}>{entry.name}</option>)}
      </select>
      <button data-testid="radio-toggle" type="button" aria-pressed={playing} className="pill-cta-secondary" onClick={toggle}>
        {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
        {playing ? '暂停电台' : '播放电台'}
      </button>
      {state.audioError && <div role="alert" className="w-full text-postmark">{state.audioError}</div>}
    </section>
  );
}

export function AmbienceDock() {
  const state = useAmbienceState();
  const { pathname, search, navigate } = useRouter();
  const [pausedFromDock, setPausedFromDock] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const onToolkit = pathname === '/toolkit' || pathname.startsWith('/toolkit/');
  const activeTool = onToolkit ? new URLSearchParams(search).get('tool') : null;
  const onFocusTool = onToolkit && activeTool === 'focus';

  const timerRunning = state.timerStatus === 'running';
  const timerPaused = state.timerStatus === 'paused';
  const audioPlaying = state.isPlaying;
  const activeLabels = getActiveTrackLabels(state);
  const hasEnabledTracks = activeLabels.length > 0;
  const isActive = audioPlaying || timerRunning;
  const isPausedHold = !isActive && (timerPaused || (pausedFromDock && hasEnabledTracks));

  // Hide only when already on the Focus Ambience panel itself, or completely idle & dismissed
  if (onFocusTool || (!isActive && !isPausedHold)) {
    return null;
  }

  const station = stationsToday().find((entry) => isStation(entry, state));
  const soundLabel = station ? station.name :
    activeLabels.length === 0
      ? '环境白噪音'
      : activeLabels.length === 1
        ? activeLabels[0]!
        : `${activeLabels[0]!} +${activeLabels.length - 1}`;

  const handlePauseOrResume = () => {
    if (isActive) {
      if (timerRunning) pauseTimer();
      if (audioPlaying) pauseAudio();
      setPausedFromDock(true);
      return;
    }
    setPausedFromDock(false);
    if (timerPaused) startTimer();
    if (hasEnabledTracks && !audioPlaying) togglePlayAll();
  };

  const handleCloseAll = () => {
    setPausedFromDock(false);
    stopAll();
    if (state.timerStatus !== 'idle') {
      resetTimer();
    }
  };

  const toggleLabel = isActive
    ? timerRunning && audioPlaying
      ? '暂停计时与声音'
      : timerRunning
        ? '暂停专注计时'
        : '暂停环境白噪音'
    : '继续计时与声音';

  const handleOpenFocus = (event: MouseEvent<HTMLAnchorElement>) => {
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
    navigate('/toolkit?tool=focus');
  };

  const showTimer = timerRunning || timerPaused;
  const showAudio = audioPlaying || (isPausedHold && hasEnabledTracks);
  const indicatorTone = !isActive
    ? 'bg-ink-muted/60'
    : timerRunning && state.timerMode !== 'focus'
      ? 'bg-postmark'
      : 'bg-accent';

  const safeDockStyle = {
    right: 'calc(1rem + env(safe-area-inset-right, 0px))',
    bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))',
    maxWidth:
      'calc(100vw - 2rem - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))',
  };

  if (collapsed) {
    return (
      <aside
        aria-label="专注计时与环境音伴随浮窗（已收起）"
        data-ambience-dock={isActive ? 'active' : 'paused'}
        style={safeDockStyle}
        className="fixed z-30"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="展开专注与环境音浮窗"
          title="展开专注与环境音浮窗"
          className="inline-flex h-10 items-center gap-1.5 rounded-full border border-hairline-strong bg-surface/92 px-3 text-[12px] font-medium text-ink shadow-[0_8px_28px_rgba(0,0,0,0.16)] backdrop-blur-md transition-colors hover:bg-surface-hover"
        >
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${indicatorTone}`} />
          {showTimer ? (
            <span className="tabular-nums-mono">{formatCountdown(state.remainingSeconds)}</span>
          ) : (
            <Volume2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label="专注计时与环境音伴随浮窗"
      data-ambience-dock={isActive ? 'active' : 'paused'}
      style={safeDockStyle}
      className="fixed z-30 flex items-center gap-1.5 rounded-full border border-hairline-strong bg-surface/92 px-2.5 py-1.5 text-ink shadow-[0_8px_28px_rgba(0,0,0,0.16)] backdrop-blur-md"
    >
      <a
        href="/toolkit?tool=focus"
        onClick={handleOpenFocus}
        aria-label="返回专注番茄钟与白噪音台"
        className="flex min-w-0 items-center gap-2 rounded-full py-1 pl-1.5 pr-2 text-[13px] text-ink no-underline transition-colors hover:bg-surface-hover"
      >
        <span
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-full ${indicatorTone}`}
        />

        {showTimer && (
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="text-[12px] text-ink-muted">
              {timerPaused ? '已暂停' : MODE_LABELS[state.timerMode]}
            </span>
            <span className="tabular-nums-mono text-[13.5px] font-medium text-ink">
              {formatCountdown(state.remainingSeconds)}
            </span>
          </span>
        )}

        {showTimer && showAudio && (
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-hairline-strong" />
        )}

        {showAudio && (
          <span className="flex min-w-0 items-center gap-1 text-[12.5px] text-ink-muted">
            <Volume2
              className={`h-3.5 w-3.5 shrink-0 ${audioPlaying ? 'text-accent' : 'text-ink-muted'}`}
              aria-hidden="true"
            />
            <span className="max-w-[116px] truncate sm:max-w-[152px]">{soundLabel}</span>
          </span>
        )}

        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
      </a>

      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-hairline" />

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={handlePauseOrResume}
          aria-label={toggleLabel}
          title={toggleLabel}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
        >
          {isActive ? (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label="收起伴随浮窗"
          title="收起为角落胶囊"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-transparent text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink"
        >
          <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={handleCloseAll}
          aria-label="关闭并停止伴随浮窗"
          title="关闭并停止伴随浮窗"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-transparent text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}

export default AmbienceDock;
