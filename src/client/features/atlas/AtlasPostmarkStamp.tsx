import { useId } from 'react';

type AtlasPostmarkStampProps = {
  date: string;
  stopIndex: number;
  compact?: boolean;
};

export function AtlasPostmarkStamp({ date, stopIndex, compact = false }: AtlasPostmarkStampProps) {
  const rawId = useId().replace(/[:]/g, '');
  const arcId = `postmark-arc-${rawId}`;
  const stationLabel = `STATION · ${String(stopIndex + 1).padStart(2, '0')}`;

  if (compact) {
    return (
      <time
        dateTime={date.replace(/\./g, '-')}
        aria-label={`邮戳日期 ${date}`}
        className="relative inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-full text-postmark -rotate-[6deg]"
      >
        <svg viewBox="0 0 60 60" className="h-full w-full">
          <circle
            cx="30"
            cy="30"
            r="27"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeOpacity="0.88"
          />
          <circle
            cx="30"
            cy="30"
            r="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.8"
            strokeDasharray="2 2"
            strokeOpacity="0.6"
          />
          <line x1="7" y1="23" x2="53" y2="23" stroke="currentColor" strokeWidth="0.65" strokeOpacity="0.45" />
          <line x1="7" y1="37" x2="53" y2="37" stroke="currentColor" strokeWidth="0.65" strokeOpacity="0.45" />
          <text
            x="30"
            y="19"
            fill="currentColor"
            fontSize="4.6"
            fontWeight="500"
            letterSpacing="0.5"
            textAnchor="middle"
            opacity="0.82"
          >
            {stationLabel}
          </text>
          <text
            x="30"
            y="32.4"
            fill="currentColor"
            fontSize="7"
            fontWeight="500"
            letterSpacing="-0.2"
            textAnchor="middle"
            className="tabular-nums-mono text-postmark"
          >
            {date}
          </text>
          <text
            x="30"
            y="43.5"
            fill="currentColor"
            fontSize="4.4"
            letterSpacing="0.9"
            textAnchor="middle"
            opacity="0.72"
          >
            ATLAS
          </text>
        </svg>
      </time>
    );
  }

  return (
    <time
      dateTime={date.replace(/\./g, '-')}
      aria-label={`邮戳日期 ${date}`}
      className="relative inline-flex h-[68px] w-[68px] shrink-0 select-none items-center justify-center rounded-full text-postmark -rotate-[7deg]"
    >
      <svg viewBox="0 0 80 80" className="h-full w-full">
        <defs>
          <path id={arcId} d="M 18,40 A 22,22 0 1,1 62,40" />
        </defs>
        <circle
          cx="40"
          cy="40"
          r="37"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeOpacity="0.88"
        />
        <circle
          cx="40"
          cy="40"
          r="31.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeDasharray="2.5 2.5"
          strokeOpacity="0.65"
        />
        <line x1="11" y1="31.5" x2="69" y2="31.5" stroke="currentColor" strokeWidth="0.7" strokeOpacity="0.45" />
        <line x1="11" y1="48.5" x2="69" y2="48.5" stroke="currentColor" strokeWidth="0.7" strokeOpacity="0.45" />
        <text
          fill="currentColor"
          fontSize="5.3"
          fontWeight="500"
          letterSpacing="1.1"
          opacity="0.82"
        >
          <textPath href={`#${arcId}`} startOffset="50%" textAnchor="middle">
            {stationLabel}
          </textPath>
        </text>
        <text
          x="40"
          y="42.4"
          fill="currentColor"
          fontSize="9.2"
          fontWeight="500"
          letterSpacing="-0.2"
          textAnchor="middle"
          className="tabular-nums-mono text-postmark"
        >
          {date}
        </text>
        <text
          x="40"
          y="60"
          fill="currentColor"
          fontSize="5.3"
          letterSpacing="1.3"
          textAnchor="middle"
          opacity="0.72"
        >
          ATLAS · LOG
        </text>
      </svg>
    </time>
  );
}
