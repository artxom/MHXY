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
      <section className="stall-glass-card px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-slate-500/10 border border-slate-500/20 flex items-center justify-center shrink-0 app-muted">
            <PackageCheck className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold flex items-center gap-1.5">
              可立即上架出货
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/15 app-muted">
                0 项命中
              </span>
            </div>
            <p className="text-xs app-muted mt-0.5">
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
      className="stall-glass-card p-4 sm:p-5 space-y-3.5 border-2 relative overflow-hidden"
      style={{
        borderColor: 'rgba(16, 185, 129, 0.55)',
        backgroundImage:
          'linear-gradient(135deg, rgba(16, 185, 129, 0.13) 0%, rgba(245, 158, 11, 0.08) 55%, transparent 100%)',
      }}
    >
      {/* Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-amber-400 to-emerald-500 text-slate-950 flex items-center justify-center shadow-md shrink-0">
            <Flame className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-extrabold tracking-tight flex items-center gap-1.5">
                可立即上架出货
              </h2>
              <span className="px-2 py-0.5 rounded-full text-xs font-extrabold bg-emerald-500 text-white shadow-sm tabular-nums">
                {sellableMatches.length} 项命中
              </span>
              {newMatchCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/45">
                  <Sparkles className="h-3 w-3" />
                  新增 {newMatchCount}
                </span>
              )}
            </div>
            <p className="text-xs app-secondary mt-0.5">
              以下物品本服第一页仍有空位且五开仓库有现货（合计{' '}
              <strong className="font-mono tabular-nums">{totalOwnedUnits}</strong> 件），上架后点「-1 已上架」实时扣减库存。
            </p>
          </div>
        </div>

        <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30">
          <TrendingUp className="h-3.5 w-3.5" />
          实时库存联动
        </span>
      </div>

      {/* Sellable Match Items */}
      <div className="space-y-2.5">
        {orderedMatches.map((match) => {
          const occupied = Math.max(0, Math.min(8, match.occupiedSlots));
          const empty = Math.max(0, match.emptySlots);

          return (
            <div
              key={`${match.category}::${match.itemName}`}
              className="rounded-xl border px-3.5 py-3 transition-all hover:shadow-md space-y-2.5"
              style={{
                backgroundColor: 'var(--app-surface)',
                borderColor: match.isNew
                  ? 'rgba(245, 158, 11, 0.5)'
                  : 'var(--app-border)',
              }}
            >
              {/* Row Top: Item identity + Slots + Live Price */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-sm font-extrabold tracking-tight">
                    {match.itemName}
                  </span>

                  <span className="px-2 py-0.5 rounded-md text-[11px] font-medium stall-glass-panel app-secondary">
                    {formatCategoryDisplay(match.category)}
                  </span>

                  {match.isNew ? (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                      新增
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-500/15 app-secondary border border-slate-500/20">
                      持续
                    </span>
                  )}

                  {/* Visual 8-slot bar */}
                  <div className="inline-flex items-center gap-1.5 pl-1">
                    <div
                      className="inline-flex items-center gap-0.5"
                      title={`已占 ${occupied} 格，空余 ${empty} 格`}
                    >
                      {Array.from({ length: 8 }).map((_, idx) => (
                        <span
                          key={idx}
                          className={`inline-block w-1.5 h-3 rounded-[2px] ${
                            idx < occupied
                              ? 'bg-slate-400/80 dark:bg-slate-500'
                              : 'bg-emerald-500/30 border border-emerald-500/75'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="font-mono text-[11px] tabular-nums">
                      <span className="app-secondary">{occupied}/8</span>
                      <span className="app-muted"> · </span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">
                        空{empty}位
                      </span>
                    </span>
                  </div>
                </div>

                <div className="text-xs font-mono font-bold tabular-nums text-amber-700 dark:text-amber-300 shrink-0">
                  {formatPriceRange(match)}
                </div>
              </div>

              {/* Row Bottom: Color-Coded Account Stock Chips + Quick "-1 已上架" Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] app-muted font-medium">五开持仓：</span>
                {match.holders.map((holder) => {
                  const slotMeta = getSquadSlotMeta(holder.slot);
                  const chipKey = `${holder.slot}|${match.category}|${match.itemName}`;
                  const isBusy = busyDecrementKey === chipKey;

                  return (
                    <div
                      key={chipKey}
                      className={`inline-flex items-center rounded-lg border overflow-hidden text-xs ${slotMeta.accentBgClass} ${slotMeta.accentBorderClass}`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectSlot(holder.slot)}
                        className={`px-2.5 py-1 font-semibold flex items-center gap-1.5 hover:opacity-85 transition-opacity ${slotMeta.accentTextClass}`}
                        title={`点击切换到 ${slotMeta.displayTitle}`}
                      >
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ backgroundColor: slotMeta.accentColor }}
                        />
                        <span>{slotMeta.shortBadge}</span>
                        <span className="font-mono font-extrabold tabular-nums">
                          ×{holder.quantity}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          onDecrementHolder(holder.slot, match.category, match.itemName)
                        }
                        className="px-2 py-1 border-l font-semibold text-[11px] bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white transition-colors inline-flex items-center gap-1 disabled:opacity-60"
                        style={{ borderColor: `${slotMeta.accentColor}44` }}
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
          );
        })}
      </div>
    </section>
  );
}
