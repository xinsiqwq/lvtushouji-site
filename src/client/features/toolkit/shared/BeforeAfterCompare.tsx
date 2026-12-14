import { useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import type { BeforeAfterCompareProps } from '../../../../shared/v70-contracts';

interface DividerProps {
  position: number;
  onChange: (position: number) => void;
  beforeLabel: string;
  afterLabel: string;
}

/** A native range also handles touch, keyboard, focus and assistive devices on a live canvas. */
export function CompareSlider({ position, onChange, beforeLabel, afterLabel }: DividerProps) {
  const percent = Math.round(position * 100);
  return (
    <div className="absolute inset-0 overflow-hidden rounded-[10px] focus-within:ring-2 focus-within:ring-accent">
      <input
        data-testid="compare-slider"
        type="range"
        aria-label={beforeLabel + '与' + afterLabel + '分屏对比位置'}
        aria-valuetext={beforeLabel + ' ' + percent + '%，' + afterLabel + ' ' + (100 - percent) + '%'}
        min={0}
        max={100}
        value={percent}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber / 100)}
        className="absolute inset-0 m-0 h-full w-full cursor-ew-resize touch-pan-y opacity-0"
        style={{ height: '100%' }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 text-[11px] leading-normal text-white">
        <span className="absolute top-3 left-3 rounded-full border border-white/20 bg-black/70 px-2.5 py-0.5">{beforeLabel}</span>
        <span className="absolute top-3 right-3 rounded-full border border-white/20 bg-black/70 px-2.5 py-0.5">{afterLabel}</span>
        <div style={{ left: percent + '%' }} className="absolute inset-y-0 w-px bg-white shadow-[0_0_6px_rgba(0,0,0,0.8)]">
          <span className="absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/80 bg-black/80 shadow-md">
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>
    </div>
  );
}

export function BeforeAfterCompare({
  beforeUrl,
  afterUrl,
  beforeLabel = '处理前',
  afterLabel = '处理后',
  aspectRatio = '3 / 2',
  className = '',
}: BeforeAfterCompareProps) {
  const [position, setPosition] = useState(0.5);
  return (
    <div className={`relative isolate overflow-hidden rounded-xl border border-hairline bg-page ${className}`} style={{ aspectRatio }}>
      <img src={afterUrl} alt={afterLabel} draggable={false} className="absolute inset-0 h-full w-full object-contain" />
      <img
        src={beforeUrl}
        alt={beforeLabel}
        draggable={false}
        className="absolute inset-0 h-full w-full bg-page object-contain"
        style={{ clipPath: `inset(0 ${100 - position * 100}% 0 0)` }}
      />
      <CompareSlider position={position} onChange={setPosition} beforeLabel={beforeLabel} afterLabel={afterLabel} />
    </div>
  );
}

export default BeforeAfterCompare;
