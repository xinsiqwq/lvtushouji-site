import { AVATAR_PRESET_META, isAvatarPreset, type AvatarPresetId } from '../../shared/sandstorm-ranks';

export type AvatarBadgeSize = 'xs' | 'sm' | 'md' | 'lg';

export type AvatarBadgeProps = {
  preset?: AvatarPresetId | string | null;
  size?: AvatarBadgeSize;
  className?: string;
  label?: string;
};

const SIZE_CLASSES: Record<AvatarBadgeSize, string> = {
  xs: 'h-5 w-5',
  sm: 'h-6 w-6',
  md: 'h-9 w-9',
  lg: 'h-14 w-14',
};

function renderPresetGlyph(preset: AvatarPresetId, accent: string) {
  switch (preset) {
    case 'orbit':
      return (
        <>
          <ellipse
            cx="16"
            cy="16"
            rx="10.5"
            ry="4.8"
            transform="rotate(-24 16 16)"
            stroke={accent}
            strokeWidth="1.75"
          />
          <circle cx="16" cy="16" r="3.4" fill={accent} />
          <circle cx="24.2" cy="11.2" r="1.8" fill="#f8fafc" />
        </>
      );
    case 'mars':
      return (
        <>
          <circle cx="16" cy="16" r="8.2" stroke={accent} strokeWidth="1.8" fill={accent} fillOpacity="0.18" />
          <path d="M10.8 13.5c2.2-1.4 4.8-1.4 7.4-.2 1.4.7 2.8.8 4.4.4" stroke={accent} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="13.2" cy="18.6" r="1.5" fill={accent} />
          <circle cx="19.6" cy="17.2" r="1.1" fill="#f8fafc" fillOpacity="0.85" />
        </>
      );
    case 'crosshair':
      return (
        <>
          <circle cx="16" cy="16" r="7.2" stroke={accent} strokeWidth="1.7" />
          <path
            d="M16 5.5v4.2M16 22.3v4.2M5.5 16h4.2M22.3 16h4.2"
            stroke={accent}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="16" cy="16" r="2" fill="#f8fafc" />
        </>
      );
    case 'nebula':
      return (
        <>
          <path
            d="M9.5 19.5c0-4.4 3.4-8.2 7.8-8.2 2.9 0 5.2 1.6 5.2 4.1 0 2.7-2.4 4.6-5.5 4.6-1.8 0-3.2-.9-3.2-2.2 0-1.1.9-1.9 2.1-1.9"
            stroke={accent}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="10.5" cy="10.8" r="1.5" fill="#f8fafc" />
          <circle cx="22.4" cy="21.2" r="1.6" fill={accent} />
        </>
      );
    case 'saturn':
      return (
        <>
          <circle cx="16" cy="16" r="5.2" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.7" />
          <path
            d="M5.8 19.8c2.6 1.5 6.8 1 11.4-.9 4.6-1.9 7.8-4.7 9-6.9"
            stroke="#f8fafc"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <path
            d="M6.2 18.7c1.6-2 5.2-4.4 9.8-6.3"
            stroke={accent}
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeOpacity="0.65"
          />
        </>
      );
    case 'falcon':
      return (
        <>
          <path
            d="M16 7.4 24.5 19.5 16 16.2 7.5 19.5 16 7.4Z"
            fill={accent}
            fillOpacity="0.24"
            stroke={accent}
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M16 16.2v8.4" stroke="#f8fafc" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );
    case 'prism':
      return (
        <>
          <polygon
            points="16,7.6 24.4,22.4 7.6,22.4"
            fill={accent}
            fillOpacity="0.2"
            stroke={accent}
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M5.5 15.2h7.6M18.6 15.2l7.8-2.4M19.4 17.6l7.2 1.2" stroke="#f8fafc" strokeWidth="1.4" strokeLinecap="round" />
        </>
      );
    case 'nova':
      return (
        <>
          <circle cx="16" cy="16" r="9.2" stroke={accent} strokeWidth="1.4" strokeDasharray="3 3" />
          <path
            d="M16 7.2 18.1 13.9 24.8 16 18.1 18.1 16 24.8 13.9 18.1 7.2 16 13.9 13.9Z"
            fill={accent}
            fillOpacity="0.3"
            stroke="#f8fafc"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
        </>
      );
  }
}

export function AvatarBadge({ preset, size = 'sm', className = '', label }: AvatarBadgeProps) {
  const safePreset: AvatarPresetId = isAvatarPreset(preset) ? preset : 'orbit';
  const meta = AVATAR_PRESET_META[safePreset];
  const sizeClass = SIZE_CLASSES[size];

  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#0f1420] shadow-xs ${sizeClass} ${className}`}
      style={{ boxShadow: `inset 0 0 0 1px ${meta.accent}33` }}
    >
      <svg viewBox="0 0 32 32" fill="none" className="h-full w-full" aria-hidden="true">
        {renderPresetGlyph(safePreset, meta.accent)}
      </svg>
    </span>
  );
}
