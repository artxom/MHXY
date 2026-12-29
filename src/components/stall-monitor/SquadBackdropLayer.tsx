import { Keyboard } from 'lucide-react';
import type { SquadSlotNumber } from '@shared/types';
import {
  SQUAD_INVENTORY_SLOTS,
  getSquadSlotMeta,
} from '@/assets/squad-backdrops';

export interface SwitchBannerPayload {
  id: number;
  slot: SquadSlotNumber;
}

interface SquadBackdropLayerProps {
  activeSlot: SquadSlotNumber;
  theme: 'dark' | 'light';
  switchBanner: SwitchBannerPayload | null;
}

export function SquadBackdropLayer({
  activeSlot,
  theme,
  switchBanner,
}: SquadBackdropLayerProps) {
  const activeMeta = getSquadSlotMeta(activeSlot);
  const isDarkTheme = theme === 'dark';
  const isDarkArtwork = activeMeta.backdropTone === 'dark';

  // Carefully calibrated artwork opacity per (theme x backdropTone) so the sect character
  // artwork glows unmistakably through while keeping every number, price, and button WCAG-crisp.
  const activeImageOpacityClass = isDarkTheme
    ? isDarkArtwork
      ? 'opacity-[0.42]'
      : 'opacity-[0.27]'
    : isDarkArtwork
      ? 'opacity-[0.22]'
      : 'opacity-[0.38]';

  // Directional scrim: stronger on the left for dense forms/tables, breathing open on the right
  // where the sect character portrait is framed.
  const scrimStyle = isDarkTheme
    ? {
        background: isDarkArtwork
          ? 'linear-gradient(100deg, rgba(11,15,23,0.92) 0%, rgba(11,15,23,0.72) 48%, rgba(11,15,23,0.34) 100%)'
          : 'linear-gradient(100deg, rgba(11,15,23,0.94) 0%, rgba(11,15,23,0.78) 50%, rgba(11,15,23,0.52) 100%)',
      }
    : {
        background: isDarkArtwork
          ? 'linear-gradient(100deg, rgba(244,246,250,0.94) 0%, rgba(244,246,250,0.82) 52%, rgba(244,246,250,0.58) 100%)'
          : 'linear-gradient(100deg, rgba(244,246,250,0.92) 0%, rgba(244,246,250,0.70) 48%, rgba(244,246,250,0.34) 100%)',
      };

  const bannerMeta = switchBanner ? getSquadSlotMeta(switchBanner.slot) : null;

  return (
    <>
      {/* Fixed full-viewport sect artwork layer scoped cleanly to the right of w-64 Sidebar */}
      <div
        className="fixed inset-y-0 left-64 right-0 z-0 pointer-events-none overflow-hidden select-none"
        aria-hidden="true"
      >
        {/* All 5 backdrops pre-mounted for instantaneous zero-flicker 500ms cross-fade */}
        {SQUAD_INVENTORY_SLOTS.map((slotMeta) => {
          const isActive = slotMeta.slot === activeSlot;
          return (
            <div
              key={slotMeta.slot}
              className={`absolute inset-0 bg-cover bg-right bg-no-repeat transition-opacity duration-500 ease-out will-change-[opacity] ${
                isActive ? activeImageOpacityClass : 'opacity-0'
              }`}
              style={{
                backgroundImage: `url(${slotMeta.backdropUrl})`,
                backgroundPosition: 'right center',
              }}
            />
          );
        })}

        {/* Theme + backdropTone adaptive directional readability scrim */}
        <div
          className="absolute inset-0 transition-all duration-500"
          style={scrimStyle}
        />

        {/* Subtle top-bottom vertical vignette for header & footer balance */}
        <div
          className="absolute inset-0"
          style={{
            background: isDarkTheme
              ? 'linear-gradient(180deg, rgba(11,15,23,0.55) 0%, transparent 18%, transparent 80%, rgba(11,15,23,0.72) 100%)'
              : 'linear-gradient(180deg, rgba(244,246,250,0.55) 0%, transparent 18%, transparent 80%, rgba(244,246,250,0.72) 100%)',
          }}
        />

        {/* Delicate sect accent radial aura in upper-right corner */}
        <div
          className="absolute -top-24 -right-24 h-96 w-96 rounded-full blur-3xl transition-colors duration-500"
          style={{
            backgroundColor: activeMeta.accentColor,
            opacity: isDarkTheme ? 0.14 : 0.11,
          }}
        />

        {/* Tasteful bottom-right corner active-account watermark badge */}
        <div className="absolute bottom-4 right-5 flex items-center gap-2.5 px-3.5 py-2 rounded-full border backdrop-blur-md transition-all duration-500 shadow-sm"
          style={{
            backgroundColor: isDarkTheme
              ? 'rgba(15, 23, 42, 0.72)'
              : 'rgba(255, 255, 255, 0.78)',
            borderColor: `${activeMeta.accentColor}55`,
          }}
        >
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0 shadow-sm"
            style={{
              backgroundColor: activeMeta.accentColor,
              boxShadow: `0 0 10px ${activeMeta.accentColor}`,
            }}
          />
          <span className="text-xs font-semibold tracking-wide" style={{ color: 'var(--app-text)' }}>
            {activeMeta.slot}速 · {activeMeta.roleLabel} · {activeMeta.sect} {activeMeta.characterName}
          </span>
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border"
            style={{
              color: activeMeta.accentColor,
              borderColor: `${activeMeta.accentColor}44`,
              backgroundColor: `${activeMeta.accentColor}16`,
            }}
          >
            按键 {activeMeta.slot}
          </span>
        </div>
      </div>

      {/* Crisp floating hotkey switch banner (top-center of main viewport) */}
      {switchBanner && bannerMeta && (
        <div
          key={switchBanner.id}
          role="status"
          aria-live="polite"
          className="fixed top-4 z-40 pointer-events-none animate-stall-switch-banner"
          style={{ left: 'calc(50% + 8rem)' }}
        >
          <div
            className="flex items-center gap-2.5 px-4 py-2.5 rounded-full border shadow-2xl backdrop-blur-md"
            style={{
              backgroundColor: isDarkTheme
                ? 'rgba(15, 23, 42, 0.92)'
                : 'rgba(255, 255, 255, 0.95)',
              borderColor: `${bannerMeta.accentColor}99`,
              boxShadow: `0 12px 32px -6px ${bannerMeta.accentColor}40`,
            }}
          >
            <span
              className="h-6 w-6 rounded-full text-xs font-extrabold text-white flex items-center justify-center shrink-0 shadow-sm"
              style={{ backgroundColor: bannerMeta.accentColor }}
            >
              {bannerMeta.slot}
            </span>
            <div className="text-xs sm:text-[13px] font-semibold whitespace-nowrap flex items-center gap-1.5">
              <span>已切换：</span>
              <span style={{ color: bannerMeta.accentColor }} className="font-bold">
                {bannerMeta.slot}速（{bannerMeta.roleLabel}）· {bannerMeta.sect}{' '}
                {bannerMeta.characterName}
              </span>
              <span className="app-muted font-normal hidden sm:inline">—</span>
              <span className="app-secondary font-medium hidden sm:inline-flex items-center gap-1">
                <Keyboard className="h-3.5 w-3.5 opacity-75" />
                直接 ⌘V 粘贴仓库截图
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
