import { CheckCircle2, ChevronRight, Flame, Loader2, Minus } from 'lucide-react';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import {
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { SquadSlotNumber, StallCategoryName } from '@shared/types';
import type { PublicScanItem, PublicSellableMatch } from './types';
import {
  SlotDots,
  formatPriceRange,
  type SelectedItemDetail,
} from './formatters';

interface SellableMatchesCardProps {
  matches: PublicSellableMatch[];
  totalSellableUnits: number;
  vacantCount: number;
  totalInventoryItems: number;
  marketLookup: Map<string, PublicScanItem>;
  unlocked?: boolean;
  busyActionKey?: string | null;
  onQuickDeduct?: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => void;
  onSelectItem: (detail: SelectedItemDetail) => void;
  onJumpSlot: (slot: SquadSlotNumber) => void;
  onJumpVacancies: () => void;
  onJumpInventory: () => void;
}

export function SellableMatchesCard({
  matches,
  totalSellableUnits,
  vacantCount,
  totalInventoryItems,
  marketLookup,
  unlocked = false,
  busyActionKey = null,
  onQuickDeduct,
  onSelectItem,
  onJumpSlot,
  onJumpVacancies,
  onJumpInventory,
}: SellableMatchesCardProps) {
  if (matches.length === 0) {
    return (
      <section aria-label="可立即上架出货">
        <div className="apple-card px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="h-10 w-10 rounded-full bg-[#34C759]/[0.12] dark:bg-[#30D158]/15 text-[#34C759] dark:text-[#30D158] flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="apple-title text-[15px] font-semibold text-[var(--apple-label)]">
                  可立即上架出货
                </h2>
                <span className="apple-tabular rounded-full bg-black/[0.055] dark:bg-white/[0.08] px-2 py-0.5 text-[11px] font-semibold text-[var(--apple-label-secondary)]">
                  0 项命中
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--apple-label-secondary)] mt-0.5">
                {totalInventoryItems === 0
                  ? '五开卡包当前为空，本地录入库存后会自动实时匹配首页空位。'
                  : `本服现有 ${vacantCount} 个首页空位，暂与五开 ${totalInventoryItems} 件库存无重合。`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 pl-[54px] sm:pl-0">
            <button
              type="button"
              onClick={onJumpVacancies}
              className="rounded-full bg-[#007AFF]/10 dark:bg-[#0A84FF]/[0.16] px-3 py-1.5 text-[12px] font-semibold text-[#007AFF] dark:text-[#409CFF] transition-colors hover:bg-[#007AFF]/[0.18] dark:hover:bg-[#0A84FF]/[0.24]"
            >
              看空位
            </button>
            <button
              type="button"
              onClick={onJumpInventory}
              className="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-3 py-1.5 text-[12px] font-semibold text-[var(--apple-label)] transition-colors hover:bg-black/[0.09] dark:hover:bg-white/[0.14]"
            >
              看卡包
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-2.5" aria-label="可立即上架出货">
      {/* Classic iOS Grouped Section Header */}
      <div className="flex items-baseline justify-between px-1">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#34C759]/15 dark:bg-[#30D158]/20 text-[#34C759] dark:text-[#30D158]">
            <Flame className="h-3 w-3" />
          </span>
          <h2 className="apple-title text-[18px] sm:text-[19px] font-bold text-[var(--apple-label)]">
            可立即上架出货
          </h2>
          <span className="apple-tabular rounded-full bg-[#34C759] dark:bg-[#30D158] px-2 py-0.5 text-[11px] font-bold text-white dark:text-[#04210C]">
            {matches.length} 项 · {totalSellableUnits} 件
          </span>
        </div>
        <span className="hidden sm:inline text-[12px] text-[var(--apple-label-secondary)]">
          点击查看摊位明细
        </span>
      </div>

      {/* Inset-Grouped Apple Pay Transaction Card */}
      <div className="apple-card overflow-hidden">
        {matches.map((match) => {
          const cat = normalizeCategoryKey(match.category);
          const key = `${cat}::${compactItemNameKey(match.item_name)}`;
          const fullMarket = marketLookup.get(key);

          return (
            <div
              key={`${match.category}::${match.item_name}`}
              role="button"
              tabIndex={0}
              onClick={() =>
                onSelectItem({
                  category: cat,
                  itemName: match.item_name,
                  market: fullMarket ?? {
                    category: match.category,
                    category_display: match.category_display,
                    item_name: match.item_name,
                    is_vacant: true,
                    occupied_slots: match.occupied_slots,
                    empty_slots: match.empty_slots,
                    page_current: 1,
                    page_total: 1,
                    pagination_text: match.pagination_text || '1/1',
                    prices: [],
                    min_price: match.min_price,
                    max_price: match.max_price,
                    stack_counts: [],
                    is_new: match.is_new,
                  },
                  holders: match.holders.map((h) => ({
                    slot: h.slot,
                    shortLabel: h.short_label,
                    characterName: h.character_name,
                    quantity: h.quantity,
                  })),
                })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.currentTarget.click();
                }
              }}
              className="apple-list-row apple-list-row-lg flex items-start sm:items-center gap-3.5 sm:gap-4 px-4 py-3.5 sm:px-5 sm:py-4 cursor-pointer outline-none focus-visible:bg-[var(--apple-card-hover)]"
            >
              {/* Crisp Static ItemIcon */}
              <div className="shrink-0 pt-0.5 sm:pt-0">
                <ItemIcon
                  category={cat}
                  itemName={match.item_name}
                  size="lg"
                  highlight="sellable"
                  badge={`×${match.total_owned}`}
                  className="hidden sm:inline-flex"
                />
                <ItemIcon
                  category={cat}
                  itemName={match.item_name}
                  size="md"
                  highlight="sellable"
                  badge={`×${match.total_owned}`}
                  className="sm:hidden"
                />
              </div>

              {/* Center Details */}
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[15.5px] font-semibold text-[var(--apple-label)] truncate">
                    {match.item_name}
                  </span>
                  <span className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                    {formatCategoryDisplay(match.category)}
                  </span>
                  {match.is_new && (
                    <span className="rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/20 px-2 py-[1.5px] text-[10.5px] font-semibold text-[#C26A00] dark:text-[#FFB340]">
                      新增
                    </span>
                  )}
                </div>

                {/* Slot Occupancy Row */}
                <div className="flex flex-wrap items-center gap-2 text-[12px] apple-tabular">
                  <SlotDots
                    occupied={match.occupied_slots}
                    empty={match.empty_slots}
                    vacant
                  />
                  <span className="text-[var(--apple-label-secondary)]">
                    {match.occupied_slots}/8
                  </span>
                  <span className="font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                    空 {match.empty_slots} 位
                  </span>
                  <span className="text-[var(--apple-label-tertiary)]">
                    {match.pagination_text || '1/1'}
                  </span>
                </div>

                {/* Apple Wallet Mini Account Pass Pills + 1-Tap 已上架 -1 */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {match.holders.map((h) => {
                    const meta = getSquadSlotMeta(h.slot);
                    const deductKey = `${h.slot}|${cat}|${match.item_name}`;
                    const isBusy = busyActionKey === deductKey;
                    return (
                      <div
                        key={h.slot}
                        className="inline-flex items-center rounded-full bg-black/[0.045] dark:bg-white/[0.08] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onJumpSlot(h.slot);
                          }}
                          className="inline-flex items-center gap-1.5 pl-2.5 pr-2 py-1 text-[11px] font-medium text-[var(--apple-label)] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
                        >
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: meta.accentColor }}
                          />
                          <span>
                            {meta.shortBadge} {h.character_name}
                          </span>
                          <span className="apple-tabular font-bold text-[#007AFF] dark:text-[#409CFF]">
                            ×{h.quantity}
                          </span>
                        </button>
                        {onQuickDeduct && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onQuickDeduct(h.slot, cat, match.item_name);
                            }}
                            title={
                              unlocked
                                ? `已上架：扣减 ${meta.shortBadge} 库存 1 件`
                                : '点击解锁并扣减库存 1 件'
                            }
                            className="inline-flex items-center gap-0.5 px-2 py-1 text-[10.5px] font-bold border-l border-[var(--apple-separator)] text-[#1D8A3E] dark:text-[#30D158] hover:bg-[#34C759]/[0.16] transition-colors disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <>
                                <Minus className="h-2.5 w-2.5" />
                                <span>已上架</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Right-Aligned Price & Chevron */}
              <div className="flex items-center gap-1.5 shrink-0 self-center pl-1">
                <div className="text-right">
                  <div className="apple-tabular text-[14px] sm:text-[15px] font-semibold text-[var(--apple-label)]">
                    {formatPriceRange(match)}
                  </div>
                  <div className="apple-tabular text-[11px] text-[#1D8A3E] dark:text-[#30D158] font-medium">
                    持有 {match.total_owned} 件
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--apple-label-tertiary)] shrink-0" />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
