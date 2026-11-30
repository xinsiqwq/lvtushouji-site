import { useState, type MouseEvent } from 'react';
import { ArrowUpRight, Pause, Play, Volume2, X } from 'lucide-react';
import { useRouter } from '../../lib/router';
import {
  formatCountdown,
  getActiveTrackLabels,
  MODE_LABELS,
  pauseAudio,
  pauseTimer,
  resetTimer,
  startTimer,
  stopAll,
  togglePlayAll,
  useAmbienceState,
} from './ambience-audio';

export function AmbienceDock() {
  const state = useAmbienceState();
  const { pathname, search, navigate } = useRouter();
  const [pausedFromDock, setPausedFromDock] = useState(false);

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

  const soundLabel =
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

  return (
    <aside
      aria-label="专注计时与环境音伴随浮窗"
      data-ambience-dock={isActive ? 'active' : 'paused'}
      className="fixed right-4 bottom-4 z-30 flex max-w-[calc(100vw-2rem)] items-center gap-1.5 rounded-full border border-hairline-strong bg-surface/92 px-2.5 py-1.5 text-ink shadow-[0_8px_28px_rgba(0,0,0,0.16)] backdrop-blur-md"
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
