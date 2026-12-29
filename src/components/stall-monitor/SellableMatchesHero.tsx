import { useMemo } from 'react';
import {
  CheckCircle2,
  Flame,
  Loader2,
  PackageCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type {
  SquadSlotNumber,
  StallCategoryName,
  StallSellableMatch,
} from '@shared/types';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import { formatCategoryDisplay, formatPriceRange } from './previewData';

interface SellableMatchesHeroProps {
  sellableMatches: StallSellableMatch[];
  hasVacancies: boolean;
  totalInventoryItems: number;
  busyDecrementKey: string | null;
  onDecrementHolder: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => void;
  onSelectSlot: (slot: SquadSlotNumber) => void;
}

export function SellableMatchesHero({
  sellableMatches,
  hasVacancies,
  totalInventoryItems,
  busyDecrementKey,
  onDecrementHolder,
  onSelectSlot,
}: SellableMatchesHeroProps) {
  const orderedMatches = useMemo(() => {
    return [...sellableMatches].sort((a, b) => {
      const newDiff = Number(Boolean(b.isNew)) - Number(Boolean(a.isNew));
      if (newDiff !== 0) return newDiff;
      return b.emptySlots - a.emptySlots;
    });
  }, [sellableMatches]);

  const totalOwnedUnits = useMemo(
    () => sellableMatches.reduce((sum, m) => sum + m.totalOwned, 0),
    [sellableMatches],
  );
  const newMatchCount = useMemo(
    () => sellableMatches.filter((m) => m.isNew).length,
    [sellableMatches],
  );

  if (sellableMatches.length === 0) {
    return (
      <section className="hig-glass-card px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-10 w-10 rounded-[13px] hig-well flex items-center justify-center shrink-0 app-muted">
            <PackageCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="hig-section-title">可立即上架出货</h2>
              <span className="hig-pill hig-pill-neutral hig-num">0 项命中</span>
            </div>
            <p className="hig-caption mt-0.5">
              {totalInventoryItems === 0
                ? '五开库存暂未录入 — 按键盘 1–5 切号后直接 ⌘V 粘贴仓库截图，命中本服空位立即高亮提示。'
                : !hasVacancies
                  ? '五开库存已就绪，点击上方「即刻检查」扫描本服摆摊空位后将自动匹配可上架物品。'
                  : '本轮发现的摆摊空位暂与五开当前仓库库存无重合；有新货入库可随时按 1–5 粘贴更新。'}
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="hig-glass-hero p-5 space-y-4 relative overflow-hidden"
      style={{
        backgroundImage:
          'radial-gradient(circle at 0% 0%, rgba(52, 199, 89, 0.14) 0%, transparent 52%), radial-gradient(circle at 100% 0%, rgba(255, 149, 0, 0.08) 0%, transparent 45%)',
      }}
    >
      {/* Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-[13px] bg-gradient-to-br from-[#34c759] to-[#248a3d] text-white flex items-center justify-center shadow-[0_6px_16px_-4px_rgba(52,199,89,0.55)] shrink-0">
            <Flame className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="hig-section-title text-base">可立即上架出货</h2>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#34c759] dark:bg-[#30d158] text-white shadow-sm hig-num">
                {sellableMatches.length} 项命中
              </span>
              {newMatchCount > 0 && (
                <span className="hig-pill hig-pill-orange hig-num">
                  <Sparkles className="h-3 w-3" />
                  新增 {newMatchCount}
                </span>
              )}
            </div>
            <p className="hig-caption mt-0.5">
              本服第一页仍有空位且五开仓库有现货（合计{' '}
              <strong
                className="font-bold hig-num"
                style={{ color: 'var(--hig-text-primary)' }}
              >
                {totalOwnedUnits}
              </strong>{' '}
              件），上架后轻点「-1 已上架」实时扣减库存。
            </p>
          </div>
        </div>

        <span className="hidden sm:inline-flex hig-pill hig-pill-green px-3 py-1">
          <TrendingUp className="h-3.5 w-3.5" />
          实时库存联动
        </span>
      </div>

      {/* Inset-Grouped Actionable Transaction Rows */}
      <div className="hig-inset-group">
        {orderedMatches.map((match) => {
          const occupied = Math.max(0, Math.min(8, match.occupiedSlots));
          const empty = Math.max(0, match.emptySlots);

          return (
            <div
              key={`${match.category}::${match.itemName}`}
              className="hig-inset-row hig-inset-row-sellable px-4 py-3.5 flex items-start gap-3.5"
            >
              {/* Crisp Static Item Icon */}
              <ItemIcon
                category={match.category}
                itemName={match.itemName}
                size="lg"
                highlight="sellable"
                className="shrink-0 mt-0.5"
              />

              {/* Right Content Column */}
              <div className="flex-1 min-w-0 space-y-2.5">
                {/* Top Transaction Line: Name + Badges + 8-Dot Gauge + Right-Aligned Bold Price */}
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[14.5px] font-bold tracking-[-0.015em]">
                        {match.itemName}
                      </span>

                      <span className="hig-pill hig-pill-neutral text-[10.5px]">
                        {formatCategoryDisplay(match.category)}
                      </span>

                      {match.isNew ? (
                        <span className="hig-pill hig-pill-orange text-[10px]">
                          新增
                        </span>
                      ) : (
                        <span className="hig-pill hig-pill-neutral text-[10px]">
                          持续
                        </span>
                      )}
                    </div>

                    {/* Minimalist 8-Dot Occupancy Gauge */}
                    <div className="flex items-center gap-2">
                      <div
                        className="hig-slot-dots"
                        title={`已占 ${occupied} 格，空余 ${empty} 格`}
                      >
                        {Array.from({ length: 8 }).map((_, idx) => (
                          <span
                            key={idx}
                            className={`hig-slot-dot ${
                              idx < occupied
                                ? 'hig-slot-dot-occupied'
                                : 'hig-slot-dot-empty'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-[11.5px] hig-num">
                        <span className="app-muted">{occupied}/8</span>
                        <span className="app-muted mx-1">·</span>
                        <span className="font-bold text-[#248a3d] dark:text-[#30d158]">
                          空 {empty} 位
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Right-Aligned Apple Pay Transaction Amount */}
                  <div className="text-right shrink-0">
                    <div className="text-[14px] font-bold hig-num tracking-tight">
                      {formatPriceRange(match)}
                    </div>
                    <div className="text-[10.5px] app-muted hig-num">
                      共持 {match.totalOwned} 件
                    </div>
                  </div>
                </div>

                {/* Bottom Line: Apple Wallet Mini Account Holder Chips + Quick "-1 已上架" */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] app-muted font-medium">五开持仓</span>
                  {match.holders.map((holder) => {
                    const slotMeta = getSquadSlotMeta(holder.slot);
                    const chipKey = `${holder.slot}|${match.category}|${match.itemName}`;
                    const isBusy = busyDecrementKey === chipKey;

                    return (
                      <div
                        key={chipKey}
                        className="inline-flex items-center rounded-full overflow-hidden text-xs shadow-sm"
                        style={{
                          backgroundColor: `${slotMeta.accentColor}16`,
                          border: `0.5px solid ${slotMeta.accentColor}48`,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectSlot(holder.slot)}
                          className={`pl-2.5 pr-2 py-1 font-semibold flex items-center gap-1.5 hover:opacity-80 transition-opacity ${slotMeta.accentTextClass}`}
                          title={`点击切换到 ${slotMeta.displayTitle}`}
                        >
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: slotMeta.accentColor }}
                          />
                          <span>{slotMeta.shortBadge}</span>
                          <span className="font-bold hig-num">×{holder.quantity}</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            onDecrementHolder(holder.slot, match.category, match.itemName)
                          }
                          className="px-2.5 py-1 font-semibold text-[11px] bg-[#34c759] hover:bg-[#2db84e] active:scale-95 dark:bg-[#30d158] dark:hover:bg-[#4cd964] text-white transition-all inline-flex items-center gap-1 disabled:opacity-60"
                          title={`从「${slotMeta.shortBadge}」库存中扣减 1 件 ${match.itemName}`}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          -1 已上架
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
