type SecretWordmarkProps = {
  variant?: 'nav' | 'hero';
  tone?: 'auto' | 'cosmic';
  className?: string;
};

/**
 * Minimalist cinema-inspired wordmark referencing the 2007 film *Secret* (不能说的秘密):
 * refined antique italic serif (`Cormorant Garamond`) paired with a miniature piano-key
 * cadence emblem and warm candlelit champagne-ivory highlight.
 */
export function SecretWordmark({
  variant = 'nav',
  tone = 'auto',
  className = '',
}: SecretWordmarkProps) {
  const isHero = variant === 'hero';
  const isCosmic = tone === 'cosmic';

  return (
    <span
      className={[
        'secret-wordmark',
        isHero ? 'secret-wordmark--hero' : 'secret-wordmark--nav',
        isCosmic ? 'secret-wordmark--cosmic' : 'secret-wordmark--auto',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Miniature 3-white / 2-black piano-key cadence emblem (subtle homage to the old piano room) */}
      <svg
        aria-hidden="true"
        viewBox="0 0 18 14"
        fill="none"
        className={
          isHero
            ? 'secret-wordmark-keys h-[15px] w-[19px] shrink-0 sm:h-[17px] sm:w-[21px]'
            : 'secret-wordmark-keys h-[12px] w-[15px] shrink-0 sm:h-[13px] sm:w-[16px]'
        }
      >
        {/* Outer vintage sheet-music hairline frame */}
        <rect
          x="1"
          y="1.25"
          width="16"
          height="11.5"
          rx="1.6"
          stroke="currentColor"
          strokeOpacity="0.46"
          strokeWidth="1"
        />
        {/* White key dividers */}
        <line
          x1="6.35"
          y1="1.5"
          x2="6.35"
          y2="12.5"
          stroke="currentColor"
          strokeOpacity="0.32"
          strokeWidth="0.9"
        />
        <line
          x1="11.65"
          y1="1.5"
          x2="11.65"
          y2="12.5"
          stroke="currentColor"
          strokeOpacity="0.32"
          strokeWidth="0.9"
        />
        {/* Two suspended antique-gold black keys */}
        <rect
          x="4.85"
          y="1.4"
          width="2.9"
          height="6.4"
          rx="0.6"
          className="secret-wordmark-black-key"
        />
        <rect
          x="10.25"
          y="1.4"
          width="2.9"
          height="6.4"
          rx="0.6"
          className="secret-wordmark-black-key"
        />
      </svg>

      <span className="secret-wordmark-text">
        <span className="secret-wordmark-initial">S</span>ecret
      </span>

      <span aria-hidden="true" className="secret-wordmark-hairline" />
    </span>
  );
}
