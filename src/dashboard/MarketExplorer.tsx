import { useMemo, useState } from 'react';
import { ArrowUpDown, ChevronRight, Info, Search, X } from 'lucide-react';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import {
  CATEGORY_OPTIONS,
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { StallCategoryName } from '@shared/types';
import type { PublicScanItem } from './types';
import {
  SlotDots,
  formatPriceRange,
  type HolderSummary,
  type SelectedItemDetail,
} from './formatters';

type MarketStatusFilter = 'all' | 'vacant' | 'owned' | 'full_p1' | 'crowded';
type MarketSortKey = 'default' | 'vacancy' | 'price_desc' | 'price_asc' | 'pages_asc';

interface MarketExplorerProps {
  allResults: PublicScanItem[];
  skippedItems: string[];
  holdersByItem: Map<string, HolderSummary[]>;
  onSelectItem: (detail: SelectedItemDetail) => void;
}

export function MarketExplorer({
  allResults,
  skippedItems,
  holdersByItem,
  onSelectItem,
}: MarketExplorerProps) {
  const [category, setCategory] = useState<'all' | StallCategoryName>('all');
  const [status, setStatus] = useState<MarketStatusFilter>('all');
  const [sortKey, setSortKey] = useState<MarketSortKey>('default');
  const [query, setQuery] = useState('');

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = allResults.filter((item) => {
      const cat = normalizeCategoryKey(item.category);
      if (category !== 'all' && cat !== category) return false;
      if (q && !item.item_name.toLowerCase().includes(q)) return false;

      const key = `${cat}::${compactItemNameKey(item.item_name)}`;
      if (status === 'vacant') return item.is_vacant;
      if (status === 'owned') return (holdersByItem.get(key)?.length ?? 0) > 0;
      if (status === 'full_p1') return !item.is_vacant && item.page_total === 1;
      if (status === 'crowded') return (item.page_total ?? 0) > 1;
      return true;
    });

    if (sortKey === 'default') return list;

    return [...list].sort((a, b) => {
      if (sortKey === 'vacancy') {
        const vDiff = Number(b.is_vacant) - Number(a.is_vacant);
        if (vDiff !== 0) return vDiff;
        return b.empty_slots - a.empty_slots;
      }
      if (sortKey === 'price_desc') {
        return (b.min_price ?? -1) - (a.min_price ?? -1);
      }
      if (sortKey === 'price_asc') {
        const ap = a.min_price ?? Number.MAX_SAFE_INTEGER;
        const bp = b.min_price ?? Number.MAX_SAFE_INTEGER;
        return ap - bp;
      }
      if (sortKey === 'pages_asc') {
        const ap = a.page_total ?? 999;
        const bp = b.page_total ?? 999;
        if (ap !== bp) return ap - bp;
        return a.occupied_slots - b.occupied_slots;
      }
      return 0;
    });
  }, [allResults, category, status, sortKey, query, holdersByItem]);

  return (
    <section className="space-y-4" aria-label="全部品类行情">
      {/* Control Strip */}
      <div className="space-y-2.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Category Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
            <button
              type="button"
              onClick={() => setCategory('all')}
              className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium shrink-0 transition-all ${
                category === 'all'
                  ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              全部 <span className="apple-tabular">{allResults.length}</span>
            </button>
            {CATEGORY_OPTIONS.map((opt) => {
              const cnt = allResults.filter(
                (r) => normalizeCategoryKey(r.category) === opt.value,
              ).length;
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

          {/* SearchField + Selects */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px] sm:w-52">
              <Search className="pointer-events-none h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--apple-label-tertiary)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`搜索 ${allResults.length} 项行情…`}
                className="apple-search-field w-full h-9 pl-9 pr-8 text-[13px]"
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

            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as MarketStatusFilter)}
              aria-label="筛选摊位状态"
              className="apple-select h-9 px-3 text-[12.5px] font-medium shrink-0"
            >
              <option value="all">全部状态</option>
              <option value="vacant">仅看有空位</option>
              <option value="owned">仅看我有库存</option>
              <option value="full_p1">1/1 满页</option>
              <option value="crowded">多页拥挤</option>
            </select>

            <div className="relative inline-flex items-center shrink-0">
              <ArrowUpDown className="pointer-events-none h-3.5 w-3.5 absolute left-2.5 text-[var(--apple-label-tertiary)]" />
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as MarketSortKey)}
                aria-label="排序方式"
                className="apple-select h-9 pl-7 pr-3 text-[12.5px] font-medium"
              >
                <option value="default">默认顺序</option>
                <option value="vacancy">空位优先</option>
                <option value="price_desc">高价优先</option>
                <option value="price_asc">低价优先</option>
                <option value="pages_asc">页数最少</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Results */}
      {filteredRows.length === 0 ? (
        <div className="apple-card py-12 px-6 text-center space-y-1">
          <p className="text-[14.5px] font-semibold text-[var(--apple-label)]">
            没有符合条件的品类行情
          </p>
          <p className="text-[12.5px] text-[var(--apple-label-secondary)]">
            尝试调整状态筛选或清空搜索关键词。
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Elevated Table */}
          <div className="hidden md:block apple-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--apple-separator)] text-left text-[11.5px] font-semibold text-[var(--apple-label-secondary)] bg-black/[0.018] dark:bg-white/[0.02]">
                    <th className="py-3 pl-5 pr-3">物品</th>
                    <th className="py-3 px-3">分类</th>
                    <th className="py-3 px-3">摊位状态</th>
                    <th className="py-3 px-3">首页占用 / 页码</th>
                    <th className="py-3 px-3 text-right">当前价格区间</th>
                    <th className="py-3 pl-3 pr-5">五开持仓</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((item) => {
                    const cat = normalizeCategoryKey(item.category);
                    const key = `${cat}::${compactItemNameKey(item.item_name)}`;
                    const holders = holdersByItem.get(key) ?? [];
                    const isSellable = item.is_vacant && holders.length > 0;

                    return (
                      <tr
                        key={key}
                        onClick={() =>
                          onSelectItem({
                            category: cat,
                            itemName: item.item_name,
                            market: item,
                            holders,
                          })
                        }
                        className={`border-b border-[var(--apple-separator)] last:border-b-0 cursor-pointer transition-colors hover:bg-[var(--apple-card-hover)] ${
                          isSellable
                            ? 'bg-[#34C759]/[0.05] dark:bg-[#30D158]/[0.07]'
                            : ''
                        }`}
                      >
                        <td className="py-2.5 pl-5 pr-3">
                          <div className="flex items-center gap-2.5">
                            <ItemIcon
                              category={cat}
                              itemName={item.item_name}
                              size="sm"
                              highlight={
                                isSellable
                                  ? 'sellable'
                                  : item.is_vacant
                                    ? 'vacant'
                                    : 'none'
                              }
                            />
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-[var(--apple-label)] truncate">
                                {item.item_name}
                              </span>
                              {item.is_vacant && item.is_new && (
                                <span className="rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/20 px-1.5 py-[1px] text-[10px] font-semibold text-[#C26A00] dark:text-[#FFB340] shrink-0">
                                  新增
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-[12px] text-[var(--apple-label-secondary)] whitespace-nowrap">
                          {formatCategoryDisplay(item.category)}
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {item.is_vacant ? (
                            <span className="apple-tabular inline-flex items-center rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/[0.18] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                              空 {item.empty_slots} 位
                            </span>
                          ) : (item.page_total ?? 0) > 1 ? (
                            <span className="inline-flex items-center rounded-full bg-[#007AFF]/10 dark:bg-[#0A84FF]/[0.16] px-2.5 py-0.5 text-[11.5px] font-medium text-[#0066D6] dark:text-[#5AC8FA]">
                              多页拥挤
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                              1/1 满页
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-2 apple-tabular text-[12px]">
                            <SlotDots
                              occupied={item.occupied_slots}
                              empty={item.empty_slots}
                              vacant={item.is_vacant}
                            />
                            <span className="text-[var(--apple-label-secondary)]">
                              {item.occupied_slots}/8
                            </span>
                            <span className="text-[var(--apple-label-tertiary)]">
                              {item.pagination_text || '—'}
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-right apple-tabular font-semibold text-[var(--apple-label)] whitespace-nowrap">
                          {formatPriceRange(item)}
                        </td>

                        <td className="py-2.5 pl-3 pr-5">
                          <div className="flex items-center justify-between gap-2">
                            {holders.length === 0 ? (
                              <span className="text-[var(--apple-label-tertiary)]">—</span>
                            ) : (
                              <div className="flex flex-wrap gap-1">
                                {holders.map((h) => {
                                  const meta = getSquadSlotMeta(h.slot);
                                  return (
                                    <span
                                      key={h.slot}
                                      className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] dark:bg-white/[0.08] px-2 py-[1.5px] text-[10.5px] font-medium text-[var(--apple-label)] apple-tabular"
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
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--apple-label-tertiary)] shrink-0" />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Inset-Grouped Apple Pay Rows */}
          <div className="md:hidden apple-card overflow-hidden">
            {filteredRows.map((item) => {
              const cat = normalizeCategoryKey(item.category);
              const key = `${cat}::${compactItemNameKey(item.item_name)}`;
              const holders = holdersByItem.get(key) ?? [];
              const isSellable = item.is_vacant && holders.length > 0;

              return (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    onSelectItem({
                      category: cat,
                      itemName: item.item_name,
                      market: item,
                      holders,
                    })
                  }
                  className="apple-list-row w-full text-left flex items-center gap-3 px-4 py-3"
                >
                  <ItemIcon
                    category={cat}
                    itemName={item.item_name}
                    size="md"
                    highlight={
                      isSellable ? 'sellable' : item.is_vacant ? 'vacant' : 'none'
                    }
                  />

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[14.5px] font-semibold text-[var(--apple-label)] truncate">
                        {item.item_name}
                      </span>
                      <span className="text-[11px] text-[var(--apple-label-tertiary)] shrink-0">
                        {formatCategoryDisplay(item.category)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] apple-tabular">
                      <SlotDots
                        occupied={item.occupied_slots}
                        empty={item.empty_slots}
                        vacant={item.is_vacant}
                      />
                      <span className="text-[var(--apple-label-secondary)]">
                        {item.occupied_slots}/8 · {item.pagination_text || '—'}
                      </span>
                      {holders.length > 0 && (
                        <span className="rounded-full bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.18] px-1.5 py-[0.5px] text-[10px] font-semibold text-[#0066D6] dark:text-[#409CFF]">
                          持 {holders.reduce((s, h) => s + h.quantity, 0)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 pl-1">
                    <div className="text-right">
                      <div className="apple-tabular text-[13.5px] font-semibold text-[var(--apple-label)]">
                        {formatPriceRange(item)}
                      </div>
                      <div
                        className={`apple-tabular text-[11px] font-medium ${
                          item.is_vacant
                            ? 'text-[#1D8A3E] dark:text-[#30D158]'
                            : 'text-[var(--apple-label-tertiary)]'
                        }`}
                      >
                        {item.is_vacant ? `空 ${item.empty_slots} 位` : '已满'}
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-[var(--apple-label-tertiary)] shrink-0" />
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Skipped Items Footnote */}
      {skippedItems.length > 0 && (
        <div className="apple-card px-4 py-3 flex items-start gap-2.5 text-[12px] text-[var(--apple-label-secondary)]">
          <Info className="h-4 w-4 shrink-0 mt-0.5 text-[#FF9500] dark:text-[#FF9F0A]" />
          <div className="leading-relaxed">
            <span className="font-semibold text-[var(--apple-label)] apple-tabular">
              本轮跳过品类 ({skippedItems.length})：
            </span>
            {skippedItems.join('、')}
          </div>
        </div>
      )}
    </section>
  );
}
