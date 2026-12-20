import { AVATAR_PRESET_META, type AvatarPresetId } from '../../../shared/sandstorm-ranks';

export function GeometricAvatar({
  preset,
  size = 36,
}: {
  preset: AvatarPresetId;
  size?: number;
}) {
  const meta = AVATAR_PRESET_META[preset] ?? AVATAR_PRESET_META.orbit;
  const color = meta.accent;

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full border border-hairline bg-surface"
      style={{ width: size, height: size, color }}
    >
      <svg
        width={Math.round(size * 0.62)}
        height={Math.round(size * 0.62)}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {preset === 'mars' && (
          <>
            <circle cx="12" cy="12" r="7" />
            <path d="M7.5 10.5c2.5 1.2 6.5 1.2 9 0" />
            <circle cx="15" cy="9" r="1" fill="currentColor" />
          </>
        )}
        {preset === 'crosshair' && (
          <>
            <circle cx="12" cy="12" r="7" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" />
          </>
        )}
        {preset === 'nebula' && (
          <>
            <path d="M12 3l2.2 5.4L20 10l-5.2 2.4L13 18l-2.6-5.2L5 11l5.2-2.4z" />
            <circle cx="18" cy="5" r="1" fill="currentColor" />
          </>
        )}
        {preset === 'saturn' && (
          <>
            <circle cx="12" cy="12" r="4.5" />
            <ellipse cx="12" cy="12" rx="10" ry="3.5" transform="rotate(-24 12 12)" />
          </>
        )}
        {preset === 'falcon' && (
          <>
            <path d="M3 14l9-9 9 9-4-1-5 6-5-6z" />
          </>
        )}
        {preset === 'prism' && (
          <>
            <polygon points="12 3 21 19 3 19" />
            <line x1="12" y1="3" x2="12" y2="19" />
          </>
        )}
        {preset === 'nova' && (
          <>
            <circle cx="12" cy="12" r="3" fill="currentColor" />
            <path d="M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5L19 19M19 5l-3.5 3.5M8.5 15.5L5 19" />
          </>
        )}
        {(preset === 'orbit' || !AVATAR_PRESET_META[preset]) && (
          <>
            <circle cx="12" cy="12" r="3.2" fill="currentColor" />
            <circle cx="12" cy="12" r="8.5" strokeDasharray="3 2.5" />
          </>
        )}
      </svg>
    </span>
  );
}
