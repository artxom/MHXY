import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Info,
  Search,
  X,
} from 'lucide-react';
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

export type MarketStatusFilter = 'all' | 'vacant' | 'owned' | 'full_p1' | 'crowded';
export type MarketSortKey =
  | 'default'
  | 'vacancy'
  | 'price_asc'
  | 'price_desc'
  | 'pages_desc'
  | 'pages_asc';

/** Effective total page count for sorting (falls back to pagination_text "a/b" when page_total is missing). */
export function resolveEffectivePageTotal(item: PublicScanItem): number | null {
  if (typeof item.page_total === 'number' && Number.isFinite(item.page_total) && item.page_total >= 0) {
    return item.page_total;
  }
  const m = /(\d+)\s*\/\s*(\d+)/.exec(item.pagination_text || '');
  if (m) {
    const parsed = Number(m[2]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Effective price for sorting (uses min_price, falling back to min of prices[] or max_price). */
export function resolveEffectivePrice(item: PublicScanItem): number | null {
  if (typeof item.min_price === 'number' && Number.isFinite(item.min_price) && item.min_price > 0) {
    return item.min_price;
  }
  if (Array.isArray(item.prices) && item.prices.length > 0) {
    const valid = item.prices.filter((p) => typeof p === 'number' && Number.isFinite(p) && p > 0);
    if (valid.length > 0) return Math.min(...valid);
  }
  if (typeof item.max_price === 'number' && Number.isFinite(item.max_price) && item.max_price > 0) {
    return item.max_price;
  }
  return null;
}

/** Pure comparator for MarketExplorer rows (exported for unit testing). */
export function sortMarketItems(
  items: PublicScanItem[],
  sortKey: MarketSortKey,
): PublicScanItem[] {
  if (sortKey === 'default') return items;

  return [...items].sort((a, b) => {
    const aPrice = resolveEffectivePrice(a);
    const bPrice = resolveEffectivePrice(b);
    const aPages = resolveEffectivePageTotal(a);
    const bPages = resolveEffectivePageTotal(b);

    if (sortKey === 'vacancy') {
      const vDiff = Number(b.is_vacant) - Number(a.is_vacant);
      if (vDiff !== 0) return vDiff;
      if (b.empty_slots !== a.empty_slots) return b.empty_slots - a.empty_slots;
      return (aPages ?? 999) - (bPages ?? 999);
    }

    if (sortKey === 'price_asc') {
      // 最不值钱优先（无报价放末尾；同价时页数多、更难卖的排前面）
      const ap = aPrice ?? Number.MAX_SAFE_INTEGER;
      const bp = bPrice ?? Number.MAX_SAFE_INTEGER;
      if (ap !== bp) return ap - bp;
      const pageDiff = (bPages ?? -1) - (aPages ?? -1);
      if (pageDiff !== 0) return pageDiff;
      return b.occupied_slots - a.occupied_slots;
    }

    if (sortKey === 'price_desc') {
      // 最值钱优先（无报价放末尾；同价时页数少、更好卖的排前面）
      const ap = aPrice ?? -1;
      const bp = bPrice ?? -1;
      if (ap !== bp) return bp - ap;
      const pageDiff = (aPages ?? 999) - (bPages ?? 999);
      if (pageDiff !== 0) return pageDiff;
      return a.occupied_slots - b.occupied_slots;
    }

    if (sortKey === 'pages_desc') {
      // 页数最多·最不好卖优先（无页数放末尾；同页数时占用满、价格低排前面）
      const ap = aPages ?? -1;
      const bp = bPages ?? -1;
      if (ap !== bp) return bp - ap;
      if (b.occupied_slots !== a.occupied_slots) {
        return b.occupied_slots - a.occupied_slots;
      }
      return (aPrice ?? Number.MAX_SAFE_INTEGER) - (bPrice ?? Number.MAX_SAFE_INTEGER);
    }

    if (sortKey === 'pages_asc') {
      // 页数最少·最好卖优先（无页数放末尾；同页数时空位多排前面）
      const ap = aPages ?? Number.MAX_SAFE_INTEGER;
      const bp = bPages ?? Number.MAX_SAFE_INTEGER;
      if (ap !== bp) return ap - bp;
      if (a.occupied_slots !== b.occupied_slots) {
        return a.occupied_slots - b.occupied_slots;
      }
      return (bPrice ?? -1) - (aPrice ?? -1);
    }

    return 0;
  });
}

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
      const pages = resolveEffectivePageTotal(item);
      if (status === 'vacant') return item.is_vacant;
      if (status === 'owned') return (holdersByItem.get(key)?.length ?? 0) > 0;
      if (status === 'full_p1') return !item.is_vacant && pages === 1;
      if (status === 'crowded') return (pages ?? 0) > 1;
      return true;
    });

    return sortMarketItems(list, sortKey);
  }, [allResults, category, status, sortKey, query, holdersByItem]);

  const togglePriceSort = () => {
    setSortKey((prev) =>
      prev === 'price_asc' ? 'price_desc' : 'price_asc',
    );
  };

  const togglePagesSort = () => {
    setSortKey((prev) =>
      prev === 'pages_desc' ? 'pages_asc' : 'pages_desc',
    );
  };

  const sortSummaryLabel =
    sortKey === 'price_asc'
      ? '按价格从低到高（最不值钱优先）'
      : sortKey === 'price_desc'
        ? '按价格从高到低（最值钱优先）'
        : sortKey === 'pages_desc'
          ? '按页数从多到少（最不好卖优先）'
          : sortKey === 'pages_asc'
            ? '按页数从少到多（最好卖优先）'
            : sortKey === 'vacancy'
              ? '按首页空位优先'
              : null;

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
                <option value="price_asc">价格最低（最不值钱）</option>
                <option value="price_desc">价格最高（最值钱）</option>
                <option value="pages_desc">页数最多（最不好卖）</option>
                <option value="pages_asc">页数最少（最好卖）</option>
                <option value="vacancy">空位优先</option>
              </select>
            </div>
          </div>
        </div>

        {/* One-Tap Quick Sort Pills (Mobile & Desktop friendly for spotting cheapest / hardest-to-sell items) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
            <span className="text-[11.5px] font-medium text-[var(--apple-label-tertiary)] shrink-0 pr-0.5">
              快速排序
            </span>
            <button
              type="button"
              onClick={togglePriceSort}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-semibold shrink-0 transition-all ${
                sortKey === 'price_asc' || sortKey === 'price_desc'
                  ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white shadow-sm'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              <span>
                {sortKey === 'price_desc'
                  ? '价格从高到低'
                  : sortKey === 'price_asc'
                    ? '价格从低到高'
                    : '按价格'}
              </span>
              {sortKey === 'price_asc' ? (
                <ArrowUp className="h-3 w-3" />
              ) : sortKey === 'price_desc' ? (
                <ArrowDown className="h-3 w-3" />
              ) : (
                <ArrowUpDown className="h-3 w-3 opacity-60" />
              )}
            </button>

            <button
              type="button"
              onClick={togglePagesSort}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-semibold shrink-0 transition-all ${
                sortKey === 'pages_desc' || sortKey === 'pages_asc'
                  ? 'bg-[#FF9500] dark:bg-[#FF9F0A] text-white dark:text-[#1c1000] shadow-sm'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              <span>
                {sortKey === 'pages_asc'
                  ? '页数从少到多'
                  : sortKey === 'pages_desc'
                    ? '页数从多到少'
                    : '按页数'}
              </span>
              {sortKey === 'pages_desc' ? (
                <ArrowDown className="h-3 w-3" />
              ) : sortKey === 'pages_asc' ? (
                <ArrowUp className="h-3 w-3" />
              ) : (
                <ArrowUpDown className="h-3 w-3 opacity-60" />
              )}
            </button>

            <button
              type="button"
              onClick={() =>
                setSortKey((prev) => (prev === 'vacancy' ? 'default' : 'vacancy'))
              }
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-semibold shrink-0 transition-all ${
                sortKey === 'vacancy'
                  ? 'bg-[#34C759] dark:bg-[#30D158] text-white dark:text-[#04210C] shadow-sm'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              空位优先
            </button>

            {sortKey !== 'default' && (
              <button
                type="button"
                onClick={() => setSortKey('default')}
                className="inline-flex items-center gap-0.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-[var(--apple-label-tertiary)] hover:text-[var(--apple-label)] shrink-0"
              >
                <X className="h-3 w-3" />
                重置
              </button>
            )}
          </div>

          {sortSummaryLabel && (
            <span className="text-[11.5px] text-[var(--apple-label-secondary)]">
              {sortSummaryLabel} · 共{' '}
              <span className="apple-tabular font-semibold text-[var(--apple-label)]">
                {filteredRows.length}
              </span>{' '}
              项
            </span>
          )}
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
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={togglePagesSort}
                        className={`inline-flex items-center gap-1 transition-colors hover:text-[var(--apple-label)] ${
                          sortKey === 'pages_desc' || sortKey === 'pages_asc'
                            ? 'text-[#FF9500] dark:text-[#FF9F0A]'
                            : ''
                        }`}
                        title="点击切换按总页数升序 / 降序排列"
                      >
                        <span>首页占用 / 页数</span>
                        {sortKey === 'pages_desc' ? (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ) : sortKey === 'pages_asc' ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-55" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={togglePriceSort}
                        className={`inline-flex items-center justify-end gap-1 ml-auto transition-colors hover:text-[var(--apple-label)] ${
                          sortKey === 'price_asc' || sortKey === 'price_desc'
                            ? 'text-[#007AFF] dark:text-[#0A84FF]'
                            : ''
                        }`}
                        title="点击切换按价格升序 / 降序排列"
                      >
                        <span>当前价格区间</span>
                        {sortKey === 'price_asc' ? (
                          <ArrowUp className="h-3.5 w-3.5" />
                        ) : sortKey === 'price_desc' ? (
                          <ArrowDown className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-55" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 pl-3 pr-5">五开持仓</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((item) => {
                    const cat = normalizeCategoryKey(item.category);
                    const key = `${cat}::${compactItemNameKey(item.item_name)}`;
                    const holders = holdersByItem.get(key) ?? [];
                    const isSellable = item.is_vacant && holders.length > 0;
                    const pageTotal = resolveEffectivePageTotal(item);
                    const isHeavilyCrowded = (pageTotal ?? 0) >= 5;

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
                          ) : (pageTotal ?? 0) > 1 ? (
                            <span
                              className={`apple-tabular inline-flex items-center rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${
                                isHeavilyCrowded
                                  ? 'bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.18] text-[#C26A00] dark:text-[#FFB340] font-semibold'
                                  : 'bg-[#007AFF]/10 dark:bg-[#0A84FF]/[0.16] text-[#0066D6] dark:text-[#5AC8FA]'
                              }`}
                            >
                              共 {pageTotal} 页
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
                            <span
                              className={
                                isHeavilyCrowded
                                  ? 'font-semibold text-[#C26A00] dark:text-[#FFB340]'
                                  : 'text-[var(--apple-label-tertiary)]'
                              }
                            >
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
              const pageTotal = resolveEffectivePageTotal(item);
              const isHeavilyCrowded = (pageTotal ?? 0) >= 5;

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
                        {item.occupied_slots}/8
                      </span>
                      <span
                        className={
                          isHeavilyCrowded
                            ? 'rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.2] px-1.5 py-[0.5px] text-[10.5px] font-semibold text-[#C26A00] dark:text-[#FFB340]'
                            : 'text-[var(--apple-label-secondary)]'
                        }
                      >
                        {item.pagination_text || '—'}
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
                            : isHeavilyCrowded
                              ? 'text-[#C26A00] dark:text-[#FFB340]'
                              : 'text-[var(--apple-label-tertiary)]'
                        }`}
                      >
                        {item.is_vacant
                          ? `空 ${item.empty_slots} 位`
                          : (pageTotal ?? 0) > 1
                            ? `共 ${pageTotal} 页`
                            : '已满'}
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
