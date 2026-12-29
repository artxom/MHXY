import { useEffect, useId, useState } from 'react';
import {
  getFallbackGlyph,
  getShoujueEmblemSpec,
  normalizeItemCategory,
  resolveItemIconUrl,
  type AbsorptionElement,
  type CanonicalItemCategory,
  type ShoujueEmblemSpec,
  type ShoujueSkillFamily,
} from '@/assets/item-icons';

export type ItemIconSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export interface ItemIconProps {
  category: string;
  itemName: string;
  size?: ItemIconSize;
  className?: string;
  badge?: string;
  highlight?: 'none' | 'vacant' | 'sellable';
}

export {
  getShoujueEmblemSpec,
  normalizeItemCategory,
  ITEM_ICON_COUNTS,
  CANONICAL_FABAO_SLUGS,
  CANONICAL_NEIDAN_SLUGS,
  CANONICAL_SHOUJUE_SPECS,
  type CanonicalItemCategory,
  type ShoujueEmblemSpec,
  type ShoujueSkillFamily,
} from '@/assets/item-icons';

export function getItemIconUrl(category: string, itemName: string): string | null {
  return resolveItemIconUrl(category, itemName);
}

// ============================================================================
// Size & Apple HIG Framing Tokens
// ============================================================================

const SIZE_CLASSES: Record<ItemIconSize, string> = {
  xs: 'h-6 w-6', // 24px
  sm: 'h-8 w-8', // 32px
  md: 'h-11 w-11', // 44px
  lg: 'h-14 w-14', // 56px
  xl: 'h-[76px] w-[76px]', // 76px
};

const BADGE_SIZE_CLASSES: Record<ItemIconSize, string> = {
  xs: 'text-[8px] px-1 py-[1px] -bottom-1 -right-1',
  sm: 'text-[9px] px-1 py-[1.5px] -bottom-1 -right-1',
  md: 'text-[10px] px-1.5 py-[2px] -bottom-1 -right-1',
  lg: 'text-[10px] px-1.5 py-[2px] -bottom-1 -right-1',
  xl: 'text-[11px] px-2 py-[2.5px] -bottom-1.5 -right-1.5',
};

const HIGHLIGHT_FRAME_CLASSES: Record<NonNullable<ItemIconProps['highlight']>, string> = {
  none: 'shadow-[0_2px_6px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.08)] dark:shadow-[0_3px_10px_rgba(0,0,0,0.45)]',
  vacant:
    'ring-[1.5px] ring-[#007AFF]/80 dark:ring-[#0A84FF]/85 shadow-[0_0_0_2.5px_rgba(0,122,255,0.16),0_2px_8px_rgba(0,122,255,0.22)] dark:shadow-[0_0_0_2.5px_rgba(10,132,255,0.24),0_2px_10px_rgba(10,132,255,0.3)]',
  sellable:
    'ring-[1.5px] ring-[#34C759]/85 dark:ring-[#30D158]/90 shadow-[0_0_0_2.5px_rgba(52,199,89,0.18),0_2px_10px_rgba(48,209,88,0.28)] dark:shadow-[0_0_0_2.5px_rgba(48,209,88,0.24),0_2px_12px_rgba(48,209,88,0.36)]',
};

const BADGE_TONE_CLASSES: Record<NonNullable<ItemIconProps['highlight']>, string> = {
  none: 'bg-[#1C1C1E]/[0.92] text-white dark:bg-[#F2F2F7] dark:text-[#1C1C1E]',
  vacant: 'bg-[#007AFF] text-white dark:bg-[#0A84FF] dark:text-white',
  sellable: 'bg-[#34C759] text-white dark:bg-[#30D158] dark:text-[#04230D]',
};

// ============================================================================
// Bespoke Apple-Refined MHXY 低级兽诀 Scroll Palette & SVG Artwork
// ============================================================================

interface ScrollPalette {
  readonly bgTop: string;
  readonly bgMid: string;
  readonly bgBottom: string;
  readonly glow: string;
  readonly rollerTop: string;
  readonly rollerBottom: string;
  readonly ribbon: string;
  readonly ribbonAccent: string;
  readonly ink: string;
  readonly seal: string;
}

const FAMILY_PALETTES: Record<ShoujueSkillFamily, ScrollPalette> = {
  physical: {
    bgTop: '#9A4433',
    bgMid: '#6E2A22',
    bgBottom: '#431815',
    glow: '#F29B59',
    rollerTop: '#C9412E',
    rollerBottom: '#7E1E16',
    ribbon: '#D93E2B',
    ribbonAccent: '#F8C674',
    ink: '#3F140B',
    seal: '#C23321',
  },
  magic: {
    bgTop: '#4A5B9A',
    bgMid: '#2D3A6B',
    bgBottom: '#1B2242',
    glow: '#78A2F7',
    rollerTop: '#4B63BA',
    rollerBottom: '#26346D',
    ribbon: '#3B82F6',
    ribbonAccent: '#BAE6FD',
    ink: '#172149',
    seal: '#3358B8',
  },
  survival: {
    bgTop: '#357863',
    bgMid: '#215243',
    bgBottom: '#133128',
    glow: '#6BD4A6',
    rollerTop: '#2E8568',
    rollerBottom: '#174A39',
    ribbon: '#10B981',
    ribbonAccent: '#A7F3D0',
    ink: '#123326',
    seal: '#177A57',
  },
  absorption: {
    bgTop: '#2F727D',
    bgMid: '#1F4F59',
    bgBottom: '#133138',
    glow: '#5ED3C8',
    rollerTop: '#267D87',
    rollerBottom: '#15474F',
    ribbon: '#14B8A6',
    ribbonAccent: '#99F6E4',
    ink: '#113037',
    seal: '#0F766E',
  },
  utility: {
    bgTop: '#9B6F3A',
    bgMid: '#714D24',
    bgBottom: '#462E14',
    glow: '#F7C971',
    rollerTop: '#B87B28',
    rollerBottom: '#6D4313',
    ribbon: '#D97706',
    ribbonAccent: '#FDE68A',
    ink: '#3A2109',
    seal: '#B45309',
  },
};

const ABSORPTION_ELEMENT_GEMS: Record<AbsorptionElement, { fill: string; ring: string }> = {
  thunder: { fill: '#A78BFA', ring: '#EDE9FE' },
  earth: { fill: '#F59E0B', ring: '#FEF3C7' },
  water: { fill: '#38BDF8', ring: '#E0F2FE' },
  fire: { fill: '#FB7185', ring: '#FFE4E6' },
};

const SCROLL_FONT_STACK =
  '"PingFang SC", "Songti SC", "Hiragino Sans GB", "Kaiti SC", "Microsoft YaHei", -apple-system, sans-serif';

interface ShoujueScrollArtworkProps {
  spec: ShoujueEmblemSpec | null;
  fallbackGlyph: string;
  compact: boolean;
}

function ShoujueScrollArtwork({
  spec,
  fallbackGlyph,
  compact,
}: ShoujueScrollArtworkProps): JSX.Element {
  const uid = useId().replace(/:/g, '');
  const family: ShoujueSkillFamily = spec?.family ?? 'utility';
  const palette = FAMILY_PALETTES[family];
  const glyph = spec?.glyph ?? fallbackGlyph;
  const elementGem = spec?.element ? ABSORPTION_ELEMENT_GEMS[spec.element] : null;
  const isSingleChar = Array.from(glyph).length <= 1;

  const bgGradId = `${uid}-bg`;
  const glowGradId = `${uid}-glow`;
  const paperGradId = `${uid}-paper`;
  const rollerGradId = `${uid}-roller`;
  const capGradId = `${uid}-cap`;

  return (
    <svg
      viewBox="0 0 120 120"
      className="h-full w-full block"
      role="img"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgGradId} x1="0" y1="0" x2="0.85" y2="1">
          <stop offset="0%" stopColor={palette.bgTop} />
          <stop offset="52%" stopColor={palette.bgMid} />
          <stop offset="100%" stopColor={palette.bgBottom} />
        </linearGradient>

        <radialGradient id={glowGradId} cx="50%" cy="46%" r="54%">
          <stop offset="0%" stopColor={palette.glow} stopOpacity="0.45" />
          <stop offset="68%" stopColor={palette.glow} stopOpacity="0.08" />
          <stop offset="100%" stopColor={palette.glow} stopOpacity="0" />
        </radialGradient>

        <linearGradient id={paperGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#E6B966" />
          <stop offset="10%" stopColor="#FDF1CC" />
          <stop offset="48%" stopColor="#FFF8E2" />
          <stop offset="88%" stopColor="#F2D18A" />
          <stop offset="100%" stopColor="#D39F4D" />
        </linearGradient>

        <linearGradient id={rollerGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.rollerTop} />
          <stop offset="38%" stopColor={palette.ribbon} />
          <stop offset="100%" stopColor={palette.rollerBottom} />
        </linearGradient>

        <linearGradient id={capGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFF0B8" />
          <stop offset="45%" stopColor="#E8B44F" />
          <stop offset="100%" stopColor="#9A661B" />
        </linearGradient>
      </defs>

      {/* Rich satin family backdrop */}
      <rect width="120" height="120" fill={`url(#${bgGradId})`} />
      <rect width="120" height="120" fill={`url(#${glowGradId})`} />

      {/* Soft ambient drop shadow behind the scroll */}
      <rect
        x="17"
        y="25"
        width="86"
        height="76"
        rx="6"
        fill="#000000"
        fillOpacity="0.24"
      />

      {/* Golden parchment scroll sheet */}
      <rect
        x="16"
        y="21"
        width="88"
        height="78"
        rx="3.5"
        fill={`url(#${paperGradId})`}
        stroke="#A46D26"
        strokeWidth="1.2"
      />

      {/* Subtle parchment inner shading under top & above bottom rollers */}
      <rect x="17" y="25" width="86" height="6" fill="#7A4B12" fillOpacity="0.22" />
      <rect x="17" y="89" width="86" height="6" fill="#7A4B12" fillOpacity="0.22" />

      {/* Fine double antique-gold manuscript frame (hidden at xs 24px for max clarity) */}
      {!compact && (
        <>
          <rect
            x="22"
            y="30"
            width="76"
            height="60"
            rx="2.5"
            fill="none"
            stroke="#B67C2C"
            strokeOpacity="0.45"
            strokeWidth="1.15"
          />
          <circle cx="60" cy="60" r="24" fill={palette.seal} fillOpacity="0.065" />
        </>
      )}

      {/* Top scroll roller + metallic gilded end caps */}
      <rect
        x="11"
        y="14"
        width="98"
        height="12"
        rx="6"
        fill={`url(#${rollerGradId})`}
        stroke="#3F1D0C"
        strokeOpacity="0.35"
        strokeWidth="1"
      />
      <rect
        x="15"
        y="16.2"
        width="90"
        height="2.2"
        rx="1.1"
        fill="#FFFFFF"
        fillOpacity="0.32"
      />
      <rect x="6.5" y="15.2" width="7.5" height="9.6" rx="2.6" fill={`url(#${capGradId})`} />
      <rect x="106" y="15.2" width="7.5" height="9.6" rx="2.6" fill={`url(#${capGradId})`} />

      {/* Bottom scroll roller + metallic gilded end caps */}
      <rect
        x="11"
        y="94"
        width="98"
        height="12"
        rx="6"
        fill={`url(#${rollerGradId})`}
        stroke="#3F1D0C"
        strokeOpacity="0.35"
        strokeWidth="1"
      />
      <rect
        x="15"
        y="96.2"
        width="90"
        height="2.2"
        rx="1.1"
        fill="#FFFFFF"
        fillOpacity="0.28"
      />
      <rect x="6.5" y="95.2" width="7.5" height="9.6" rx="2.6" fill={`url(#${capGradId})`} />
      <rect x="106" y="95.2" width="7.5" height="9.6" rx="2.6" fill={`url(#${capGradId})`} />

      {/* Silk lacquer binding accent tabs on rollers */}
      <rect x="52" y="14" width="16" height="12" rx="2" fill={palette.ribbonAccent} fillOpacity="0.32" />
      <rect x="52" y="94" width="16" height="12" rx="2" fill={palette.ribbonAccent} fillOpacity="0.28" />

      {/* Subtle calligraphy mark centered on parchment */}
      <text
        x="60"
        y={isSingleChar ? '60' : '58'}
        textAnchor="middle"
        dominantBaseline="central"
        fill={palette.ink}
        fontFamily={SCROLL_FONT_STACK}
        fontSize={isSingleChar ? 46 : 33}
        fontWeight="700"
        letterSpacing={isSingleChar ? '0' : '-0.03em'}
      >
        {glyph}
      </text>

      {/* Traditional mini family seal stamp (or elemental gemstone for 吸收) */}
      {!compact &&
        (elementGem ? (
          <g>
            <circle
              cx="90.5"
              cy="83"
              r="4.6"
              fill={elementGem.fill}
              stroke={elementGem.ring}
              strokeWidth="1.3"
            />
            <circle cx="89.1" cy="81.6" r="1.2" fill="#FFFFFF" fillOpacity="0.82" />
          </g>
        ) : (
          <g opacity="0.84">
            <rect
              x="85.5"
              y="78.2"
              width="9.2"
              height="9.2"
              rx="2"
              fill={palette.seal}
            />
            <rect
              x="87"
              y="79.7"
              width="6.2"
              height="6.2"
              rx="1.1"
              fill="none"
              stroke="#FFF8E2"
              strokeOpacity="0.72"
              strokeWidth="0.85"
            />
          </g>
        ))}
    </svg>
  );
}

// ============================================================================
// Neutral Fallback Emblem (for unknown/unrecognized items or broken image load)
// ============================================================================

interface NeutralFallbackArtworkProps {
  category: CanonicalItemCategory | null;
  glyph: string;
}

function NeutralFallbackArtwork({
  category,
  glyph,
}: NeutralFallbackArtworkProps): JSX.Element {
  const uid = useId().replace(/:/g, '');
  const gradId = `${uid}-fallback`;
  const isSingleChar = Array.from(glyph).length <= 1;

  const [start, end, accent] =
    category === '低级内丹'
      ? ['#2563EB', '#1E3A8A', '#93C5FD']
      : category === '法宝'
        ? ['#B45309', '#78350F', '#FDE68A']
        : ['#4B5563', '#1F2937', '#E5E7EB'];

  return (
    <svg
      viewBox="0 0 120 120"
      className="h-full w-full block"
      role="img"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={start} />
          <stop offset="100%" stopColor={end} />
        </linearGradient>
      </defs>
      <rect width="120" height="120" fill={`url(#${gradId})`} />
      <circle
        cx="60"
        cy="60"
        r="40"
        fill="none"
        stroke={accent}
        strokeOpacity="0.32"
        strokeWidth="2.5"
      />
      <text
        x="60"
        y="62"
        textAnchor="middle"
        dominantBaseline="central"
        fill="#FFFFFF"
        fontFamily={SCROLL_FONT_STACK}
        fontSize={isSingleChar ? 44 : 32}
        fontWeight="700"
      >
        {glyph}
      </text>
    </svg>
  );
}

// ============================================================================
// Main Shared ItemIcon Component
// ============================================================================

export function ItemIcon({
  category,
  itemName,
  size = 'md',
  className = '',
  badge,
  highlight = 'none',
}: ItemIconProps): JSX.Element {
  const iconUrl = getItemIconUrl(category, itemName);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [iconUrl]);

  const normalizedCategory = normalizeItemCategory(category);
  const shoujueSpec =
    !iconUrl || imgFailed
      ? normalizedCategory === '低级兽诀' || normalizedCategory === null
        ? getShoujueEmblemSpec(itemName)
        : null
      : null;

  const isShoujueArtwork =
    (!iconUrl || imgFailed) && (normalizedCategory === '低级兽诀' || shoujueSpec !== null);

  const fallbackGlyph = getFallbackGlyph(itemName);
  const trimmedBadge = badge?.trim();

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center select-none ${SIZE_CLASSES[size]} ${className}`.trim()}
      title={itemName}
      data-item-category={normalizedCategory ?? category}
      data-item-name={itemName}
    >
      <span
        className={`relative block h-full w-full overflow-hidden rounded-[22%] bg-[#B58D6A] ${HIGHLIGHT_FRAME_CLASSES[highlight]}`}
      >
        {iconUrl && !imgFailed ? (
          <img
            src={iconUrl}
            alt={itemName}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover scale-[1.03]"
          />
        ) : isShoujueArtwork ? (
          <ShoujueScrollArtwork
            spec={shoujueSpec}
            fallbackGlyph={fallbackGlyph}
            compact={size === 'xs'}
          />
        ) : (
          <NeutralFallbackArtwork category={normalizedCategory} glyph={fallbackGlyph} />
        )}

        {/* Apple iOS squircle specular gloss & subtle hairline inner ring */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[22%] bg-gradient-to-b from-white/[0.18] via-transparent to-black/[0.08] ring-1 ring-inset ring-black/10 dark:ring-white/15"
        />
      </span>

      {trimmedBadge ? (
        <span
          className={`pointer-events-none absolute z-10 inline-flex items-center justify-center rounded-full font-semibold leading-none tabular-nums shadow-sm ring-1 ring-white/85 dark:ring-[#1C1C1E]/90 ${BADGE_SIZE_CLASSES[size]} ${BADGE_TONE_CLASSES[highlight]}`}
        >
          {trimmedBadge}
        </span>
      ) : null}
    </span>
  );
}
