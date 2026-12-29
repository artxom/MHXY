import { useEffect } from 'react';
import { ArrowUpRight, CheckCircle2, Loader2, Minus, X } from 'lucide-react';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import { formatCategoryDisplay } from '@/components/stall-monitor/previewData';
import type { SquadSlotNumber, StallCategoryName } from '@shared/types';
import {
  formatPriceRange,
  isFabaoCategory,
  type SelectedItemDetail,
} from './formatters';

interface ItemDetailSheetProps {
  detail: SelectedItemDetail | null;
  busyActionKey?: string | null;
  onQuickDeduct?: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => void;
  onClose: () => void;
  onJumpSlot: (slot: SquadSlotNumber) => void;
}

export function ItemDetailSheet({
  detail,
  busyActionKey = null,
  onQuickDeduct,
  onClose,
  onJumpSlot,
}: ItemDetailSheetProps) {
  useEffect(() => {
    if (!detail) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [detail, onClose]);

  if (!detail) return null;

  const { category, itemName, market, holders } = detail;
  const isVacant = Boolean(market?.is_vacant);
  const totalOwned = holders.reduce((s, h) => s + h.quantity, 0);
  const isSellable = isVacant && totalOwned > 0;
  const fabao = isFabaoCategory(category);
  const occupied = Math.max(0, Math.min(8, market?.occupied_slots ?? 0));
  const empty = Math.max(0, market?.empty_slots ?? 8 - occupied);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${itemName} 摆摊详情`}
    >
      {/* Frosted Backdrop */}
      <div
        onClick={onClose}
        className="apple-sheet-backdrop fixed inset-0 bg-black/45 dark:bg-black/70 backdrop-blur-md"
      />

      {/* Apple Pay Confirmation Sheet */}
      <div className="apple-sheet-panel relative z-10 w-full sm:max-w-[460px] max-h-[90vh] overflow-y-auto rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.45)]">
        {/* Mobile Grabber Pill */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span className="h-1 w-9 rounded-full bg-black/20 dark:bg-white/25" />
        </div>

        {/* Sticky Sheet Header */}
        <div className="flex items-center justify-between px-5 pt-3 sm:pt-4 pb-2">
          <span className="text-[12px] font-semibold tracking-tight text-[var(--apple-label-secondary)]">
            {formatCategoryDisplay(category)} · 摊位明细
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭详情"
            className="h-7 w-7 rounded-full bg-black/[0.08] dark:bg-white/[0.12] text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)] flex items-center justify-center transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4">
          {/* Hero Item Identity */}
          <div className="flex items-center gap-4 pt-1">
            <ItemIcon
              category={category}
              itemName={itemName}
              size="xl"
              highlight={isSellable ? 'sellable' : isVacant ? 'vacant' : 'none'}
              badge={totalOwned > 0 ? `×${totalOwned}` : undefined}
            />
            <div className="min-w-0 flex-1 space-y-1.5">
              <h3 className="apple-display text-[22px] font-bold leading-tight text-[var(--apple-label)] break-words">
                {itemName}
              </h3>

              <div className="flex flex-wrap items-center gap-1.5">
                {isSellable ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759] dark:bg-[#30D158] px-2.5 py-0.5 text-[11.5px] font-bold text-white dark:text-[#04210C]">
                    <CheckCircle2 className="h-3 w-3" />
                    可立即上架出货
                  </span>
                ) : isVacant ? (
                  <span className="apple-tabular rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/20 px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                    首页空 {empty} 位
                  </span>
                ) : market ? (
                  <span className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                    {(market.page_total ?? 0) > 1 ? '多页拥挤' : '1/1 满页'}
                  </span>
                ) : (
                  <span className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                    本轮未采集
                  </span>
                )}

                {market?.is_vacant && market.is_new && (
                  <span className="rounded-full bg-[#FF9500]/[0.16] dark:bg-[#FF9F0A]/[0.22] px-2 py-0.5 text-[11px] font-semibold text-[#C26A00] dark:text-[#FFB340]">
                    本轮新增
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Market Price Summary Cards */}
          {market && (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-[18px] bg-white dark:bg-[#2C2C2E] p-3.5 border border-black/[0.05] dark:border-white/[0.07]">
                <div className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                  {fabao ? '最低单价' : '最低标价'}
                </div>
                <div className="mt-1 apple-display apple-tabular text-[20px] font-bold text-[var(--apple-label)]">
                  {market.min_price !== null
                    ? market.min_price.toLocaleString('zh-CN')
                    : '—'}
                </div>
              </div>

              <div className="rounded-[18px] bg-white dark:bg-[#2C2C2E] p-3.5 border border-black/[0.05] dark:border-white/[0.07]">
                <div className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                  {fabao ? '最高单价' : '最高标价'}
                </div>
                <div className="mt-1 apple-display apple-tabular text-[20px] font-bold text-[var(--apple-label)]">
                  {market.max_price !== null
                    ? market.max_price.toLocaleString('zh-CN')
                    : '—'}
                </div>
              </div>
            </div>
          )}

          {/* Visual 8-Slot Page-1 Stall Occupancy Grid */}
          {market && (
            <div className="rounded-[20px] bg-white dark:bg-[#2C2C2E] p-4 border border-black/[0.05] dark:border-white/[0.07] space-y-3">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-semibold text-[var(--apple-label)]">
                  第一页 8 格摊位占用
                </span>
                <span className="apple-tabular text-[var(--apple-label-secondary)]">
                  {occupied}/8 已占 · 分页 {market.pagination_text || '1/1'}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {Array.from({ length: 8 }).map((_, idx) => {
                  const isOcc = idx < occupied;
                  const price = isOcc ? market.prices[idx] : undefined;
                  const stack = isOcc ? market.stack_counts[idx] : undefined;

                  return (
                    <div
                      key={idx}
                      className={`rounded-[13px] px-2 py-2.5 text-center transition-colors ${
                        isOcc
                          ? 'bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.06]'
                          : isVacant
                            ? 'bg-[#34C759]/10 dark:bg-[#30D158]/[0.14] border border-dashed border-[#34C759]/65 dark:border-[#30D158]/65'
                            : 'bg-black/[0.03] dark:bg-white/[0.04]'
                      }`}
                    >
                      <div className="apple-tabular text-[10px] font-medium text-[var(--apple-label-tertiary)]">
                        #{idx + 1}
                      </div>
                      {isOcc ? (
                        <div className="mt-0.5">
                          <div className="apple-tabular text-[12px] font-semibold text-[var(--apple-label)] truncate">
                            {price !== undefined
                              ? price.toLocaleString('zh-CN')
                              : '已占'}
                          </div>
                          {stack !== undefined && stack > 0 && (
                            <div className="apple-tabular text-[10px] font-medium text-[#007AFF] dark:text-[#5AC8FA]">
                              堆 ×{stack}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="mt-0.5 text-[11.5px] font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                          空位
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Extra Prices & Stack Breakdown if any */}
              {market.prices.length > 0 && (
                <div className="pt-1 border-t border-[var(--apple-separator)] space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--apple-label-secondary)]">
                    <span>在售标价明细 ({market.prices.length} 笔)</span>
                    <span className="apple-tabular font-medium">
                      {formatPriceRange(market)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {market.prices.map((p, idx) => {
                      const stack = market.stack_counts[idx];
                      return (
                        <span
                          key={`${p}-${idx}`}
                          className="apple-tabular inline-flex items-center gap-1 rounded-lg bg-[#F2F2F7] dark:bg-[#1C1C1E] px-2 py-1 text-[11.5px] font-medium text-[var(--apple-label)]"
                        >
                          <span>{p.toLocaleString('zh-CN')}</span>
                          {stack !== undefined && stack > 0 && (
                            <span className="text-[10px] text-[#007AFF] dark:text-[#5AC8FA]">
                              ×{stack}
                            </span>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5-Account Holdings Breakdown */}
          <div className="rounded-[20px] bg-white dark:bg-[#2C2C2E] border border-black/[0.05] dark:border-white/[0.07] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--apple-separator)]">
              <span className="text-[12.5px] font-semibold text-[var(--apple-label)]">
                五开持仓明细
              </span>
              <span className="apple-tabular text-[12px] font-semibold text-[#007AFF] dark:text-[#409CFF]">
                合计 {totalOwned} 件
              </span>
            </div>

            {holders.length === 0 ? (
              <div className="px-4 py-4 text-[12.5px] text-[var(--apple-label-secondary)]">
                当前五开卡包暂无该物品库存。
              </div>
            ) : (
              <div>
                {holders.map((h) => {
                  const meta = getSquadSlotMeta(h.slot);
                  const deductKey = `${h.slot}|${category}|${itemName}`;
                  const isBusy = busyActionKey === deductKey;
                  return (
                    <div
                      key={h.slot}
                      className="apple-list-row apple-list-row-tight flex items-center justify-between gap-2 px-4 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onJumpSlot(h.slot);
                        }}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: meta.accentColor }}
                        />
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-[var(--apple-label)] truncate">
                            {meta.speedLabel} · {meta.sect} {h.characterName}
                          </div>
                          <div className="text-[11px] text-[var(--apple-label-secondary)]">
                            {meta.roleLabel} · 点击前往该账号卡包
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="apple-tabular rounded-full bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.18] px-2.5 py-0.5 text-[12.5px] font-bold text-[#0066D6] dark:text-[#409CFF]">
                          ×{h.quantity}
                        </span>
                        {onQuickDeduct && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onQuickDeduct(h.slot, category, itemName)}
                            className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/20 px-2.5 py-1 text-[11.5px] font-bold text-[#1D8A3E] dark:text-[#30D158] hover:opacity-85 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <>
                                <Minus className="h-3 w-3" />
                                已上架
                              </>
                            )}
                          </button>
                        )}
                        <ArrowUpRight className="h-3.5 w-3.5 text-[var(--apple-label-tertiary)]" />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Full-Width Apple Done Action */}
          <button
            type="button"
            onClick={onClose}
            className="w-full h-11 rounded-[15px] bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold tracking-tight transition-opacity hover:opacity-90 active:opacity-80"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
