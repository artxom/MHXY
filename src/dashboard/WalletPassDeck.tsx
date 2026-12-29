import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Flame,
  Layers,
  Loader2,
  Minus,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  SQUAD_INVENTORY_SLOTS,
  getSquadSlotMeta,
} from '@/assets/squad-backdrops';
import { CatalogItemPicker } from '@/components/stall-monitor/CatalogItemPicker';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import {
  CATEGORY_OPTIONS,
  FALLBACK_STALL_CATALOG,
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { SquadSlotNumber, StallCategoryName } from '@shared/types';
import type {
  PublicInventoryAccount,
  PublicInventoryState,
  PublicScanItem,
} from './types';
import {
  formatDateTime,
  formatPriceRange,
  type HolderSummary,
  type SelectedItemDetail,
} from './formatters';

interface WalletPassDeckProps {
  inventory: PublicInventoryState;
  accountsList: PublicInventoryAccount[];
  activeAccountCount: number;
  selectedSlot: 'all' | SquadSlotNumber;
  onSelectSlot: (slot: 'all' | SquadSlotNumber) => void;
  marketLookup: Map<string, PublicScanItem>;
  onSelectItem: (detail: SelectedItemDetail) => void;
  unlocked: boolean;
  busyActionKey: string | null;
  onOpenUpload: (slot: SquadSlotNumber) => void;
  onAdjustItem: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
    delta: number,
  ) => Promise<void>;
  onDeleteItem: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => Promise<void>;
  onManualAddItem: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
    quantity: number,
  ) => Promise<void>;
  onClearSlot: (
    slot: SquadSlotNumber,
    category?: StallCategoryName,
  ) => Promise<void>;
}

const PASS_GRADIENTS: Record<SquadSlotNumber, string> = {
  1: 'linear-gradient(135deg, #2d1826 0%, #1d141c 52%, #131115 100%)', // 女儿村 Rose-Obsidian
  2: 'linear-gradient(135deg, #241a35 0%, #171422 52%, #111017 100%)', // 阴曹地府 Deep Amethyst
  3: 'linear-gradient(135deg, #2b2213 0%, #1c1812 52%, #131210 100%)', // 普陀山 Warm Gold-Obsidian
  4: 'linear-gradient(135deg, #132533 0%, #121b24 52%, #101318 100%)', // 花果山 Ocean-Slate
  5: 'linear-gradient(135deg, #31171a 0%, #1f1315 52%, #141011 100%)', // 魔王寨 Crimson-Obsidian
};

export function WalletPassDeck({
  inventory,
  accountsList,
  activeAccountCount,
  selectedSlot,
  onSelectSlot,
  marketLookup,
  onSelectItem,
  unlocked,
  busyActionKey,
  onOpenUpload,
  onAdjustItem,
  onDeleteItem,
  onManualAddItem,
  onClearSlot,
}: WalletPassDeckProps) {
  const [category, setCategory] = useState<'all' | StallCategoryName>('all');
  const [onlyVacant, setOnlyVacant] = useState(false);
  const [query, setQuery] = useState('');

  // Inline manual item entry drawer
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSlot, setManualSlot] = useState<SquadSlotNumber>(1);
  const [manualCat, setManualCat] = useState<StallCategoryName>('低级兽诀');
  const [manualName, setManualName] = useState('');
  const [manualQty, setManualQty] = useState(1);
  const [submittingManual, setSubmittingManual] = useState(false);

  // 2-step clear confirmation
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    setConfirmClear(false);
    if (selectedSlot !== 'all') {
      setManualSlot(selectedSlot);
    }
  }, [selectedSlot, category]);

  const effectiveUploadSlot: SquadSlotNumber =
    selectedSlot === 'all' ? 1 : selectedSlot;

  const handleManualAdd = async () => {
    if (!manualName.trim()) return;
    const target = selectedSlot === 'all' ? manualSlot : selectedSlot;
    setSubmittingManual(true);
    try {
      await onManualAddItem(
        target,
        manualCat,
        manualName.trim(),
        Math.max(1, Math.floor(manualQty || 1)),
      );
      setManualName('');
      setManualQty(1);
    } finally {
      setSubmittingManual(false);
    }
  };

  // Count how many held items per slot currently match a first-page vacancy
  const vacantCountBySlot = useMemo(() => {
    const counts = new Map<number, number>();
    for (const acc of accountsList) {
      let vac = 0;
      for (const [rawCat, bucket] of Object.entries(acc.items ?? {})) {
        const cat = normalizeCategoryKey(rawCat);
        for (const [itemName, qty] of Object.entries(bucket ?? {})) {
          if (!qty || qty <= 0) continue;
          const market = marketLookup.get(`${cat}::${compactItemNameKey(itemName)}`);
          if (market?.is_vacant) vac += 1;
        }
      }
      counts.set(acc.slot, vac);
    }
    return counts;
  }, [accountsList, marketLookup]);

  const inventoryRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const agg = new Map<
      string,
      {
        category: StallCategoryName;
        itemName: string;
        totalQuantity: number;
        holders: HolderSummary[];
        market: PublicScanItem | undefined;
      }
    >();

    const targetSlots: SquadSlotNumber[] =
      selectedSlot === 'all' ? [1, 2, 3, 4, 5] : [selectedSlot];

    for (const slot of targetSlots) {
      const acc = inventory.accounts?.[String(slot)];
      if (!acc) continue;
      for (const [rawCat, bucket] of Object.entries(acc.items ?? {})) {
        const cat = normalizeCategoryKey(rawCat);
        if (category !== 'all' && cat !== category) continue;
        for (const [itemName, qty] of Object.entries(bucket ?? {})) {
          if (!qty || qty <= 0) continue;
          if (q && !itemName.toLowerCase().includes(q)) continue;
          const key = `${cat}::${compactItemNameKey(itemName)}`;
          const market = marketLookup.get(key);
          if (onlyVacant && !market?.is_vacant) continue;

          const existing = agg.get(key);
          const holder: HolderSummary = {
            slot,
            shortLabel: acc.short_label,
            characterName: acc.character_name,
            quantity: qty,
          };
          if (existing) {
            existing.totalQuantity += qty;
            existing.holders.push(holder);
          } else {
            agg.set(key, {
              category: cat,
              itemName,
              totalQuantity: qty,
              holders: [holder],
              market,
            });
          }
        }
      }
    }

    const catRank: Record<StallCategoryName, number> = {
      低级兽诀: 0,
      低级内丹: 1,
      法宝: 2,
    };

    return Array.from(agg.values()).sort((a, b) => {
      const vacDiff = Number(Boolean(b.market?.is_vacant)) - Number(Boolean(a.market?.is_vacant));
      if (vacDiff !== 0) return vacDiff;
      const qtyDiff = b.totalQuantity - a.totalQuantity;
      if (qtyDiff !== 0) return qtyDiff;
      const catDiff = catRank[a.category] - catRank[b.category];
      if (catDiff !== 0) return catDiff;
      return a.itemName.localeCompare(b.itemName, 'zh-CN');
    });
  }, [inventory, selectedSlot, category, onlyVacant, query, marketLookup]);

  const activeAccount =
    selectedSlot === 'all'
      ? null
      : accountsList.find((a) => a.slot === selectedSlot) ?? null;

  return (
    <section className="space-y-4" aria-label="五开卡包与库存">
      {/* Apple Wallet Pass Deck: swipeable on mobile, refined 3-column Wallet grid on desktop */}
      <div className="flex sm:grid sm:grid-cols-2 lg:grid-cols-3 gap-3 overflow-x-auto sm:overflow-visible snap-x snap-mandatory apple-no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 py-1">
        {/* Master Summary Pass: 全部五开汇总 */}
        <button
          type="button"
          onClick={() => onSelectSlot('all')}
          className={`apple-pass-card w-[238px] sm:w-auto shrink-0 snap-start h-[126px] p-4 text-left flex flex-col justify-between text-white ${
            selectedSlot === 'all'
              ? 'opacity-100'
              : 'opacity-90 hover:opacity-100'
          }`}
          style={{
            background:
              'radial-gradient(100% 100% at 100% 0%, rgba(10,132,255,0.28) 0%, transparent 60%), linear-gradient(140deg, #27282e 0%, #17171b 55%, #0e0e11 100%)',
            border:
              selectedSlot === 'all'
                ? '0.5px solid rgba(10,132,255,0.85)'
                : '0.5px solid rgba(255,255,255,0.16)',
            boxShadow:
              selectedSlot === 'all'
                ? '0 0 0 2px #0A84FF, inset 0 1px 0 rgba(255,255,255,0.22), 0 14px 30px -12px rgba(10,132,255,0.45)'
                : 'inset 0 1px 0 rgba(255,255,255,0.14), 0 8px 22px -12px rgba(0,0,0,0.45)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-white/70">
              <Layers className="h-3.5 w-3.5 text-[#0A84FF]" />
              五开总卡包
            </span>
            {selectedSlot === 'all' ? (
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0A84FF] text-white">
                <Check className="h-3 w-3 stroke-[2.5]" />
              </span>
            ) : (
              <span className="flex items-center gap-1">
                {SQUAD_INVENTORY_SLOTS.map((s) => (
                  <span
                    key={s.slot}
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: s.accentColor }}
                  />
                ))}
              </span>
            )}
          </div>

          <div>
            <div className="text-[15px] font-bold tracking-tight text-white">
              全部五开汇总
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="apple-display apple-tabular text-[26px] font-bold leading-none">
                {inventory.total_items}
                <span className="ml-1 text-[12px] font-medium text-white/60">件</span>
              </span>
              <span className="apple-tabular text-[11.5px] text-white/60">
                {activeAccountCount}/5 号有货
              </span>
            </div>
          </div>
        </button>

        {/* 5 Individual Account Apple Wallet Passes */}
        {SQUAD_INVENTORY_SLOTS.map((meta) => {
          const acc = accountsList.find((a) => a.slot === meta.slot);
          const total = acc?.total_count ?? 0;
          const distinct = acc?.distinct_item_count ?? 0;
          const vacHits = vacantCountBySlot.get(meta.slot) ?? 0;
          const active = selectedSlot === meta.slot;
          const hasStock = total > 0;

          return (
            <button
              key={meta.slot}
              type="button"
              onClick={() => onSelectSlot(meta.slot)}
              className={`apple-pass-card w-[238px] sm:w-auto shrink-0 snap-start h-[126px] p-4 text-left flex flex-col justify-between text-white ${
                active
                  ? 'opacity-100'
                  : hasStock
                    ? 'opacity-95 hover:opacity-100'
                    : 'opacity-80 hover:opacity-95'
              }`}
              style={{
                background: PASS_GRADIENTS[meta.slot],
                borderColor: active ? meta.accentColor : 'rgba(255,255,255,0.13)',
                borderWidth: '0.5px',
                borderStyle: 'solid',
                boxShadow: active
                  ? `0 0 0 2px ${meta.accentColor}, inset 0 1px 0 rgba(255,255,255,0.22), 0 14px 30px -12px ${meta.accentColor}66`
                  : 'inset 0 1px 0 rgba(255,255,255,0.14), 0 8px 20px -12px rgba(0,0,0,0.42)',
              }}
            >
              {/* Sect Character Artwork Watermark (masked cleanly on the right edge) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 right-0 w-[62%] overflow-hidden"
                style={{
                  WebkitMaskImage:
                    'linear-gradient(to left, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.34) 48%, transparent 100%)',
                  maskImage:
                    'linear-gradient(to left, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.34) 48%, transparent 100%)',
                }}
              >
                <img
                  src={meta.backdropUrl}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className={`h-full w-full object-cover object-top transition-transform duration-300 ${
                    active ? 'scale-105 opacity-70' : 'opacity-45'
                  }`}
                />
              </div>

              {/* Subtle Sect Accent Radial Glow */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `radial-gradient(75% 95% at 0% 0%, ${meta.accentColor}2e 0%, transparent 68%)`,
                }}
              />

              {/* Top Pass Row */}
              <div className="relative z-10 flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 min-w-0">
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: meta.accentColor }}
                  />
                  <span className="text-[11px] font-semibold text-white/80 truncate">
                    {meta.speedLabel} · {meta.sect}
                  </span>
                </div>
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <span className="rounded-full bg-white/[0.12] px-2 py-[1.5px] text-[10px] font-medium text-white/85 backdrop-blur-sm">
                    {meta.roleLabel}
                  </span>
                  {active && (
                    <span
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full text-white"
                      style={{ backgroundColor: meta.accentColor }}
                    >
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    </span>
                  )}
                </div>
              </div>

              {/* Bottom Pass Identity & Inventory Figure */}
              <div className="relative z-10">
                <div className="flex items-center gap-2">
                  <span className="text-[15.5px] font-bold tracking-tight text-white drop-shadow-sm">
                    {acc?.character_name || meta.characterName}
                  </span>
                  {vacHits > 0 && (
                    <span className="apple-tabular rounded-full bg-[#30D158] px-1.5 py-[1px] text-[10px] font-bold text-[#04210C]">
                      可出 {vacHits}
                    </span>
                  )}
                </div>

                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="apple-display apple-tabular text-[26px] font-bold leading-none text-white">
                    {total}
                    <span className="ml-1 text-[12px] font-medium text-white/60">
                      件
                    </span>
                  </span>
                  <span className="apple-tabular text-[11.5px] text-white/65">
                    {hasStock ? `${distinct} 种品类` : '暂无库存'}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Action Bar: Upload Screenshot + Manual Add + Clear */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenUpload(effectiveUploadSlot)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] px-3.5 py-2 text-[12.5px] font-semibold text-white shadow-sm hover:opacity-90 active:opacity-80"
          >
            <Upload className="h-3.5 w-3.5" />
            上传仓库截图
            {selectedSlot !== 'all' && (
              <span className="opacity-85">
                ({getSquadSlotMeta(selectedSlot).shortBadge})
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setManualOpen((p) => !p)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-semibold transition-all ${
              manualOpen
                ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                : 'bg-[var(--apple-card)] text-[var(--apple-label)] border border-[var(--apple-card-border)] hover:opacity-85'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            手动录入
          </button>
        </div>

        {selectedSlot !== 'all' && (activeAccount?.total_count ?? 0) > 0 && (
          <div className="flex items-center gap-1.5 text-[12px]">
            {confirmClear ? (
              <>
                <span className="font-semibold text-[#FF3B30] dark:text-[#FF6961]">
                  确认清空
                  {category !== 'all' ? `「${formatCategoryDisplay(category)}」` : '该号全部'}？
                </span>
                <button
                  type="button"
                  disabled={busyActionKey !== null}
                  onClick={() => {
                    void onClearSlot(
                      selectedSlot,
                      category === 'all' ? undefined : category,
                    ).then(() => setConfirmClear(false));
                  }}
                  className="rounded-full bg-[#FF3B30] px-2.5 py-1 text-[11.5px] font-bold text-white"
                >
                  确认清空
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-1 text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-[#FF3B30] dark:text-[#FF6961] hover:bg-[#FF3B30]/[0.08]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {category !== 'all'
                  ? `清空${formatCategoryDisplay(category)}`
                  : '清空当前号'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Manual Add Card */}
      {manualOpen && (
        <div className="apple-card p-4 space-y-3 relative z-20">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-bold text-[var(--apple-label)]">
              手动录入规范物品（102 项全量目录）
            </span>
            <button
              type="button"
              onClick={() => setManualOpen(false)}
              className="text-[var(--apple-label-tertiary)] hover:text-[var(--apple-label)]"
              aria-label="收起手动录入"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <CatalogItemPicker
            catalog={FALLBACK_STALL_CATALOG}
            category={manualCat}
            value={manualName}
            compact
            onChange={(nextCat, nextName) => {
              setManualCat(nextCat);
              setManualName(nextName);
            }}
          />

          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            {selectedSlot === 'all' && (
              <select
                value={manualSlot}
                onChange={(e) =>
                  setManualSlot(Number(e.target.value) as SquadSlotNumber)
                }
                aria-label="选择录入账号"
                className="apple-select h-9 px-3 text-[12.5px] font-medium"
              >
                {SQUAD_INVENTORY_SLOTS.map((s) => (
                  <option key={s.slot} value={s.slot}>
                    {s.shortBadge} · {s.characterName}
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1.5">
              <span className="text-[var(--apple-label-secondary)] font-medium">数量</span>
              <input
                type="number"
                min={1}
                max={999}
                value={manualQty}
                onChange={(e) =>
                  setManualQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manualName.trim()) {
                    e.preventDefault();
                    void handleManualAdd();
                  }
                }}
                className="apple-search-field w-16 h-9 text-center apple-tabular text-[13px] font-semibold"
              />
            </div>

            <button
              type="button"
              disabled={!manualName.trim() || submittingManual}
              onClick={() => void handleManualAdd()}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] px-4 h-9 text-[12.5px] font-semibold text-white hover:opacity-90 disabled:opacity-45"
            >
              {submittingManual ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              加入{' '}
              {getSquadSlotMeta(
                selectedSlot === 'all' ? manualSlot : selectedSlot,
              ).shortBadge}
            </button>
          </div>
        </div>
      )}

      {/* Filter Strip + SearchField */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
          <button
            type="button"
            onClick={() => setOnlyVacant((p) => !p)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold shrink-0 transition-all ${
              onlyVacant
                ? 'bg-[#34C759] dark:bg-[#30D158] text-white dark:text-[#04210C] shadow-sm'
                : 'bg-[var(--apple-card)] text-[var(--apple-label)] border border-[var(--apple-card-border)] hover:opacity-85'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            仅看当前有空位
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
            全部分类
          </button>

          {CATEGORY_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setCategory(opt.value)}
              className={`rounded-full px-3 py-1.5 text-[12.5px] font-medium shrink-0 transition-all ${
                category === opt.value
                  ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-60 shrink-0">
          <Search className="pointer-events-none h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--apple-label-tertiary)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索库存物品…"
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

      {/* Selected Pass Header Caption */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--apple-label-secondary)]">
          {selectedSlot === 'all' ? (
            <span>全部五开持仓清单</span>
          ) : (
            <>
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: getSquadSlotMeta(selectedSlot).accentColor }}
              />
              <span>
                {getSquadSlotMeta(selectedSlot).displayTitle} · 库存清单
              </span>
            </>
          )}
          <span className="apple-tabular text-[12px] font-medium text-[var(--apple-label-tertiary)]">
            ({inventoryRows.length} 种)
          </span>
        </div>
        {(activeAccount?.updated_at || inventory.updated_at) && (
          <span className="apple-tabular text-[11.5px] text-[var(--apple-label-tertiary)]">
            更新于 {formatDateTime(activeAccount?.updated_at ?? inventory.updated_at)}
          </span>
        )}
      </div>

      {/* Inset-Grouped Apple Pay Inventory List */}
      {inventoryRows.length === 0 ? (
        <div className="apple-card py-12 px-6 text-center space-y-1.5">
          <p className="text-[14.5px] font-semibold text-[var(--apple-label)]">
            {selectedSlot === 'all'
              ? '当前筛选条件下暂无库存物品'
              : `${getSquadSlotMeta(selectedSlot).characterName} 暂未录入对应库存`}
          </p>
          <p className="text-[12.5px] text-[var(--apple-label-secondary)]">
            {onlyVacant
              ? '该角色当前库存中暂无首页空位物品，可关闭「仅看当前有空位」查看全部持仓。'
              : '点击上方「上传仓库截图」或「手动录入」即可同步五开库存。'}
          </p>
        </div>
      ) : (
        <div className="apple-card overflow-hidden">
          {inventoryRows.map((row) => {
            const isVacant = Boolean(row.market?.is_vacant);
            const singleRowKey =
              selectedSlot !== 'all'
                ? `${selectedSlot}|${row.category}|${row.itemName}`
                : '';
            const rowBusy = Boolean(singleRowKey && busyActionKey === singleRowKey);

            return (
              <div
                key={`${row.category}::${row.itemName}`}
                className="apple-list-row flex items-center gap-3 px-4 py-3.5 sm:px-5"
              >
                <button
                  type="button"
                  onClick={() =>
                    onSelectItem({
                      category: row.category,
                      itemName: row.itemName,
                      market: row.market,
                      holders: row.holders,
                    })
                  }
                  className="flex items-center gap-3.5 min-w-0 flex-1 text-left"
                >
                  <ItemIcon
                    category={row.category}
                    itemName={row.itemName}
                    size="md"
                    highlight={isVacant ? 'sellable' : 'none'}
                  />

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[15px] font-semibold text-[var(--apple-label)] truncate">
                        {row.itemName}
                      </span>
                      <span className="text-[11.5px] text-[var(--apple-label-tertiary)]">
                        {formatCategoryDisplay(row.category)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                      {row.market ? (
                        row.market.is_vacant ? (
                          <span className="apple-tabular rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/[0.18] px-2 py-[1px] text-[11px] font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                            空 {row.market.empty_slots} 位 · {row.market.occupied_slots}/8
                          </span>
                        ) : (
                          <span className="apple-tabular text-[var(--apple-label-secondary)]">
                            {(row.market.page_total ?? 0) > 1 ? `共 ${row.market.page_total} 页` : '1/1 满页'} ·{' '}
                            {row.market.pagination_text || '—'}
                          </span>
                        )
                      ) : (
                        <span className="text-[var(--apple-label-tertiary)]">
                          本轮未采集行情
                        </span>
                      )}

                      {/* Show mini holder pills when viewing combined 5-box summary */}
                      {selectedSlot === 'all' &&
                        row.holders.map((h) => {
                          const meta = getSquadSlotMeta(h.slot);
                          return (
                            <span
                              key={h.slot}
                              className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] dark:bg-white/[0.08] px-2 py-[1px] text-[10.5px] font-medium text-[var(--apple-label-secondary)] apple-tabular"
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
                  </div>
                </button>

                {/* Right-Aligned Stepper (single slot) OR Quantity Pill (all slots) + Market Price */}
                <div className="flex items-center gap-2 shrink-0 pl-1">
                  {selectedSlot !== 'all' ? (
                    <div className="flex items-center gap-1.5">
                      <div className="text-right hidden sm:block pr-1">
                        <div className="apple-tabular text-[12px] font-medium text-[var(--apple-label-secondary)]">
                          {row.market ? formatPriceRange(row.market) : '—'}
                        </div>
                      </div>
                      <div className="inline-flex items-center rounded-full bg-black/[0.055] dark:bg-white/[0.1] p-0.5">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() =>
                            void onAdjustItem(selectedSlot, row.category, row.itemName, -1)
                          }
                          aria-label="减少 1"
                          title={unlocked ? '库存 -1' : '解锁并修改库存'}
                          className="h-7 w-7 rounded-full flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.14] disabled:opacity-45"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-7 text-center apple-tabular text-[13px] font-bold text-[var(--apple-label)]">
                          {rowBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin mx-auto" />
                          ) : (
                            row.totalQuantity
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() =>
                            void onAdjustItem(selectedSlot, row.category, row.itemName, 1)
                          }
                          aria-label="增加 1"
                          title={unlocked ? '库存 +1' : '解锁并修改库存'}
                          className="h-7 w-7 rounded-full flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.14] disabled:opacity-45"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={rowBusy}
                        onClick={() =>
                          void onDeleteItem(selectedSlot, row.category, row.itemName)
                        }
                        aria-label="删除该物品库存"
                        className="h-7 w-7 rounded-full flex items-center justify-center text-[#FF3B30] dark:text-[#FF6961] hover:bg-[#FF3B30]/[0.12] disabled:opacity-45"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectItem({
                          category: row.category,
                          itemName: row.itemName,
                          market: row.market,
                          holders: row.holders,
                        })
                      }
                      className="flex items-center gap-2"
                    >
                      <div className="text-right space-y-0.5">
                        <div className="flex items-center justify-end gap-1.5">
                          <span className="apple-tabular rounded-full bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.18] px-2.5 py-0.5 text-[12.5px] font-bold text-[#0066D6] dark:text-[#409CFF]">
                            ×{row.totalQuantity}
                          </span>
                        </div>
                        <div className="apple-tabular text-[12px] font-medium text-[var(--apple-label-secondary)]">
                          {row.market ? formatPriceRange(row.market) : '—'}
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 text-[var(--apple-label-tertiary)] shrink-0" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
