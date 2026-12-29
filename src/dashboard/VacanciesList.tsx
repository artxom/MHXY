import { useMemo, useState } from 'react';
import { ChevronRight, Flame, Search, X } from 'lucide-react';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import {
  CATEGORY_OPTIONS,
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { StallCategoryName } from '@shared/types';
import type { PublicScanItem, PublicSellableMatch } from './types';
import {
  SlotDots,
  formatPriceRange,
  type HolderSummary,
  type SelectedItemDetail,
} from './formatters';

interface VacanciesListProps {
  vacancies: PublicScanItem[];
  sellableLookup: Map<string, PublicSellableMatch>;
  holdersByItem: Map<string, HolderSummary[]>;
  onlySellable: boolean;
  onChangeOnlySellable: (value: boolean) => void;
  onSelectItem: (detail: SelectedItemDetail) => void;
}

export function VacanciesList({
  vacancies,
  sellableLookup,
  holdersByItem,
  onlySellable,
  onChangeOnlySellable,
  onSelectItem,
}: VacanciesListProps) {
  const [category, setCategory] = useState<'all' | StallCategoryName>('all');
  const [query, setQuery] = useState('');

  const sellableCount = sellableLookup.size;

  const groupedVacancies = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<StallCategoryName, PublicScanItem[]>();

    for (const hit of vacancies) {
      const cat = normalizeCategoryKey(hit.category);
      if (category !== 'all' && cat !== category) continue;
      const key = `${cat}::${compactItemNameKey(hit.item_name)}`;
      if (onlySellable && !sellableLookup.has(key)) continue;
      if (q && !hit.item_name.toLowerCase().includes(q)) continue;
      const list = map.get(cat) ?? [];
      list.push(hit);
      map.set(cat, list);
    }

    const order: StallCategoryName[] = ['低级兽诀', '低级内丹', '法宝'];
    return order
      .filter((k) => map.has(k))
      .map((catKey) => ({
        key: catKey,
        displayName: formatCategoryDisplay(catKey),
        items: map.get(catKey) ?? [],
      }));
  }, [vacancies, category, onlySellable, query, sellableLookup]);

  return (
    <section className="space-y-4" aria-label="本服摆摊空位">
      {/* iOS Filter & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
          <button
            type="button"
            onClick={() => onChangeOnlySellable(!onlySellable)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold shrink-0 transition-all ${
              onlySellable
                ? 'bg-[#34C759] dark:bg-[#30D158] text-white dark:text-[#04210C] shadow-sm'
                : 'bg-[var(--apple-card)] text-[var(--apple-label)] border border-[var(--apple-card-border)] hover:opacity-85'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            <span>仅看可出货</span>
            <span className="apple-tabular opacity-80">{sellableCount}</span>
          </button>

          <button
            type="button"
            onClick={() => setCategory('all')}
            className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium shrink-0 transition-all ${
              category === 'all'
                ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
            }`}
          >
            全部 <span className="apple-tabular">{vacancies.length}</span>
          </button>

          {CATEGORY_OPTIONS.map((opt) => {
            const cnt = vacancies.filter(
              (v) => normalizeCategoryKey(v.category) === opt.value,
            ).length;
            if (cnt === 0) return null;
            const active = category === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setCategory(opt.value)}
                className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium shrink-0 transition-all ${
                  active
                    ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                    : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
                }`}
              >
                {opt.label} <span className="apple-tabular">{cnt}</span>
              </button>
            );
          })}
        </div>

        {/* iOS SearchField */}
        <div className="relative w-full md:w-60 shrink-0">
          <Search className="pointer-events-none h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--apple-label-tertiary)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索空位物品…"
            className="apple-search-field w-full h-9 pl-9 pr-8 text-[13.5px]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 rounded-full bg-black/20 dark:bg-white/25 text-white dark:text-black flex items-center justify-center"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
      </div>

      {groupedVacancies.length === 0 ? (
        <div className="apple-card py-12 px-6 text-center space-y-1.5">
          <p className="text-[14.5px] font-semibold text-[var(--apple-label)]">
            {vacancies.length === 0 ? '暂未发现第一页空位' : '没有匹配的空位物品'}
          </p>
          <p className="text-[12.5px] text-[var(--apple-label-secondary)]">
            {onlySellable
              ? '当前无库存重合空位，可关闭「仅看可出货」查看全部本服空位。'
              : '可尝试清空搜索词或切换分类查看。'}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedVacancies.map((group) => (
            <div key={group.key} className="space-y-2">
              {/* iOS Inset Grouped Section Header */}
              <div className="flex items-center justify-between px-1.5">
                <h3 className="text-[13px] font-semibold tracking-tight text-[var(--apple-label-secondary)]">
                  {group.displayName}
                </h3>
                <span className="apple-tabular text-[12px] font-medium text-[var(--apple-label-tertiary)]">
                  {group.items.length} 项空位
                </span>
              </div>

              <div className="apple-card overflow-hidden">
                {group.items.map((hit) => {
                  const key = `${group.key}::${compactItemNameKey(hit.item_name)}`;
                  const holders = holdersByItem.get(key) ?? [];
                  const isSellable = holders.length > 0;
                  const visiblePrices = hit.prices.slice(0, 6);
                  const hiddenPrices = Math.max(0, hit.prices.length - visiblePrices.length);

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() =>
                        onSelectItem({
                          category: group.key,
                          itemName: hit.item_name,
                          market: hit,
                          holders,
                        })
                      }
                      className="apple-list-row w-full text-left flex items-start sm:items-center gap-3.5 px-4 py-3.5 sm:px-5 sm:py-3.5"
                    >
                      <ItemIcon
                        category={group.key}
                        itemName={hit.item_name}
                        size="md"
                        highlight={isSellable ? 'sellable' : 'vacant'}
                        className="mt-0.5 sm:mt-0"
                      />

                      <div className="min-w-0 flex-1 space-y-1">
                        {/* Title + status tags */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[15px] font-semibold text-[var(--apple-label)] truncate">
                            {hit.item_name}
                          </span>
                          {hit.is_new ? (
                            <span className="rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/20 px-2 py-[1px] text-[10.5px] font-semibold text-[#C26A00] dark:text-[#FFB340]">
                              新增
                            </span>
                          ) : (
                            <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.07] px-2 py-[1px] text-[10.5px] font-medium text-[var(--apple-label-tertiary)]">
                              持续
                            </span>
                          )}
                          {hit.stack_counts.length > 0 && (
                            <span className="apple-tabular rounded-full bg-[#007AFF]/10 dark:bg-[#0A84FF]/[0.16] px-2 py-[1px] text-[10.5px] font-medium text-[#0066D6] dark:text-[#5AC8FA]">
                              堆叠 {hit.stack_counts.slice(0, 4).join('/')}
                              {hit.stack_counts.length > 4 ? '…' : ''}
                            </span>
                          )}
                        </div>

                        {/* 8-dot slot occupancy gauge */}
                        <div className="flex flex-wrap items-center gap-2 text-[12px] apple-tabular">
                          <SlotDots
                            occupied={hit.occupied_slots}
                            empty={hit.empty_slots}
                            vacant
                          />
                          <span className="text-[var(--apple-label-secondary)]">
                            {hit.occupied_slots}/8
                          </span>
                          <span className="font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                            空 {hit.empty_slots} 位
                          </span>
                          <span className="text-[var(--apple-label-tertiary)]">
                            {hit.pagination_text || '1/1'}
                          </span>
                        </div>

                        {/* Compact inline listed prices + five-box holder pills */}
                        {(visiblePrices.length > 0 || holders.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            {visiblePrices.map((p, idx) => (
                              <span
                                key={`${p}-${idx}`}
                                className="apple-tabular rounded-md bg-black/[0.045] dark:bg-white/[0.07] px-1.5 py-[1px] text-[11px] font-medium text-[var(--apple-label-secondary)]"
                              >
                                {p.toLocaleString('zh-CN')}
                              </span>
                            ))}
                            {hiddenPrices > 0 && (
                              <span className="apple-tabular text-[11px] text-[var(--apple-label-tertiary)]">
                                +{hiddenPrices}
                              </span>
                            )}

                            {holders.map((h) => {
                              const meta = getSquadSlotMeta(h.slot);
                              return (
                                <span
                                  key={h.slot}
                                  className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/[0.18] px-2 py-[1.5px] text-[10.5px] font-semibold text-[#1D8A3E] dark:text-[#30D158] apple-tabular"
                                >
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ backgroundColor: meta.accentColor }}
                                  />
                                  {meta.shortBadge} ×{h.quantity}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Right Price & Disclosure Chevron */}
                      <div className="flex items-center gap-1.5 shrink-0 self-center pl-1">
                        <div className="text-right">
                          <div className="apple-tabular text-[14px] sm:text-[15px] font-semibold text-[var(--apple-label)]">
                            {formatPriceRange(hit)}
                          </div>
                          {hit.prices.length > 0 && (
                            <div className="apple-tabular text-[11px] text-[var(--apple-label-tertiary)]">
                              {hit.prices.length} 笔在售
                            </div>
                          )}
                        </div>
                        <ChevronRight className="h-4 w-4 text-[var(--apple-label-tertiary)] shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
