import { useEffect, useMemo, useState } from 'react';
import {
  Flame,
  Layers,
  Loader2,
  Minus,
  Package,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  SquadSlotNumber,
  StallCatalogDto,
  StallCategoryName,
  StallInventoryState,
  StallVacancyHit,
} from '@shared/types';
import {
  SQUAD_INVENTORY_SLOTS,
  getSquadSlotMeta,
} from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import { formatDateTime } from '@/store/format';
import { CatalogItemPicker } from './CatalogItemPicker';
import {
  CANONICAL_CATEGORIES,
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from './previewData';

interface SquadInventoryPanelProps {
  activeSlot: SquadSlotNumber;
  onSelectSlot: (slot: SquadSlotNumber) => void;
  inventory: StallInventoryState;
  catalog: StallCatalogDto;
  vacancies: StallVacancyHit[];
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
  onClearInventory: (
    slot: SquadSlotNumber,
    category?: StallCategoryName,
  ) => Promise<void>;
}

export function SquadInventoryPanel({
  activeSlot,
  onSelectSlot,
  inventory,
  catalog,
  vacancies,
  onAdjustItem,
  onDeleteItem,
  onManualAddItem,
  onClearInventory,
}: SquadInventoryPanelProps) {
  const [viewMode, setViewMode] = useState<'single' | 'all'>('single');
  const [categoryFilter, setCategoryFilter] = useState<'all' | StallCategoryName>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Manual entry form state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualCategory, setManualCategory] = useState<StallCategoryName>('低级兽诀');
  const [manualItemName, setManualItemName] = useState('');
  const [manualQty, setManualQty] = useState(1);
  const [manualTargetSlot, setManualTargetSlot] = useState<SquadSlotNumber>(activeSlot);
  const [submittingManual, setSubmittingManual] = useState(false);

  // Per-item busy & 2-step clear confirmation
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmClearTarget, setConfirmClearTarget] = useState<
    null | { scope: 'slot' } | { scope: 'category'; category: StallCategoryName }
  >(null);

  useEffect(() => {
    setConfirmClearTarget(null);
  }, [activeSlot]);

  const activeMeta = getSquadSlotMeta(activeSlot);
  const activeAccount = inventory.accounts[activeSlot];

  // Fast lookup set for items that are currently vacant in stall
  const vacantItemKeys = useMemo(() => {
    const set = new Set<string>();
    for (const hit of vacancies) {
      if (!hit.isVacant) continue;
      const cat = normalizeCategoryKey(hit.category);
      set.add(`${cat}::${compactItemNameKey(hit.itemName)}`);
    }
    return set;
  }, [vacancies]);

  const isItemVacant = (cat: StallCategoryName, itemName: string) =>
    vacantItemKeys.has(`${cat}::${compactItemNameKey(itemName)}`);

  // Single-account grouped data
  const singleGrouped = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return CANONICAL_CATEGORIES.filter(
      (cat) => categoryFilter === 'all' || categoryFilter === cat,
    ).map((cat) => {
      const catMap = activeAccount?.items[cat] ?? {};
      const entries = Object.entries(catMap)
        .filter(([name, qty]) => qty > 0 && (!q || name.toLowerCase().includes(q)))
        .sort(([a], [b]) => {
          const aVac = isItemVacant(cat, a) ? 1 : 0;
          const bVac = isItemVacant(cat, b) ? 1 : 0;
          if (aVac !== bVac) return bVac - aVac;
          return a.localeCompare(b, 'zh-CN');
        });
      const total = entries.reduce((sum, [, qty]) => sum + qty, 0);
      return {
        category: cat,
        displayName: formatCategoryDisplay(cat),
        entries,
        total,
        rawCount: Object.values(catMap).reduce((s, v) => s + (v > 0 ? v : 0), 0),
      };
    });
  }, [activeAccount, categoryFilter, searchQuery, vacantItemKeys]);

  // All-5 summary grouped data
  const allGrouped = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return CANONICAL_CATEGORIES.filter(
      (cat) => categoryFilter === 'all' || categoryFilter === cat,
    ).map((cat) => {
      const itemMap = new Map<
        string,
        {
          itemName: string;
          total: number;
          holders: Array<{ slot: SquadSlotNumber; quantity: number }>;
        }
      >();

      for (const slot of [1, 2, 3, 4, 5] as SquadSlotNumber[]) {
        const catItems = inventory.accounts[slot]?.items[cat] ?? {};
        for (const [name, qty] of Object.entries(catItems)) {
          if (qty <= 0) continue;
          if (q && !name.toLowerCase().includes(q)) continue;
          const existing = itemMap.get(name);
          if (existing) {
            existing.total += qty;
            existing.holders.push({ slot, quantity: qty });
          } else {
            itemMap.set(name, {
              itemName: name,
              total: qty,
              holders: [{ slot, quantity: qty }],
            });
          }
        }
      }

      const rows = Array.from(itemMap.values()).sort((a, b) => {
        const aVac = isItemVacant(cat, a.itemName) ? 1 : 0;
        const bVac = isItemVacant(cat, b.itemName) ? 1 : 0;
        if (aVac !== bVac) return bVac - aVac;
        return b.total - a.total || a.itemName.localeCompare(b.itemName, 'zh-CN');
      });

      const total = rows.reduce((sum, r) => sum + r.total, 0);
      return {
        category: cat,
        displayName: formatCategoryDisplay(cat),
        rows,
        total,
      };
    });
  }, [inventory.accounts, categoryFilter, searchQuery, vacantItemKeys]);

  const runItemAction = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  const handleManualSubmit = async () => {
    if (!manualItemName.trim()) return;
    const targetSlot = viewMode === 'single' ? activeSlot : manualTargetSlot;
    setSubmittingManual(true);
    try {
      await onManualAddItem(
        targetSlot,
        manualCategory,
        manualItemName.trim(),
        Math.max(1, Math.floor(manualQty || 1)),
      );
      setManualItemName('');
      setManualQty(1);
    } finally {
      setSubmittingManual(false);
    }
  };

  const handleExecuteClear = async () => {
    if (!confirmClearTarget) return;
    const key =
      confirmClearTarget.scope === 'slot'
        ? `clear-slot-${activeSlot}`
        : `clear-cat-${activeSlot}-${confirmClearTarget.category}`;
    setBusyKey(key);
    try {
      if (confirmClearTarget.scope === 'slot') {
        await onClearInventory(activeSlot);
      } else {
        await onClearInventory(activeSlot, confirmClearTarget.category);
      }
      setConfirmClearTarget(null);
    } finally {
      setBusyKey(null);
    }
  };

  const displayedTotal =
    viewMode === 'single' ? activeAccount?.totalCount ?? 0 : inventory.totalItems;

  return (
    <section
      className={`hig-glass-card p-5 space-y-4 relative ${manualOpen ? 'z-20' : ''}`}
    >
      {/* Header & Authentic iOS Segmented Control */}
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0">
          <h2 className="hig-section-title flex items-center gap-2">
            <Package className="h-4 w-4 text-[#007aff] dark:text-[#0a84ff] shrink-0" />
            <span>五开仓库库存</span>
          </h2>
          <p className="hig-caption mt-0.5">
            {viewMode === 'single' ? (
              <span className="inline-flex items-center gap-1.5 flex-wrap">
                <span
                  className="h-2 w-2 rounded-full inline-block shrink-0"
                  style={{ backgroundColor: activeMeta.accentColor }}
                />
                <span
                  className="font-bold"
                  style={{ color: activeMeta.accentColor }}
                >
                  {activeMeta.displayTitle}
                </span>
                <span className="hig-num">· {activeAccount?.totalCount ?? 0} 件</span>
              </span>
            ) : (
              <span className="hig-num">
                全部五开汇总 · 共{' '}
                <strong style={{ color: 'var(--hig-text-primary)' }}>
                  {inventory.totalItems}
                </strong>{' '}
                件库存
              </span>
            )}
          </p>
        </div>

        {/* iOS Segmented Control */}
        <div className="hig-segmented shrink-0">
          <button
            type="button"
            onClick={() => {
              setViewMode('single');
              setConfirmClearTarget(null);
            }}
            className={`hig-segmented-btn ${
              viewMode === 'single' ? 'hig-segmented-btn-active' : ''
            }`}
          >
            {activeMeta.shortBadge}
          </button>
          <button
            type="button"
            onClick={() => {
              setViewMode('all');
              setConfirmClearTarget(null);
            }}
            className={`hig-segmented-btn inline-flex items-center gap-1 ${
              viewMode === 'all' ? 'hig-segmented-btn-active' : ''
            }`}
          >
            <Users className="h-3 w-3" />
            全部汇总
          </button>
        </div>
      </div>

      {/* iOS SearchField + Manual Add + Category Filter Pills */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="h-3.5 w-3.5 app-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索库存物品名称…"
              className="hig-input w-full pl-9 pr-8 py-1.5 text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 app-muted hover:text-current"
                aria-label="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setManualTargetSlot(activeSlot);
              setManualOpen((prev) => !prev);
            }}
            className={`hig-btn hig-btn-sm shrink-0 ${
              manualOpen ? 'hig-btn-primary' : 'hig-btn-secondary'
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            手动录入
          </button>
        </div>

        {/* Category Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`hig-filter-pill hig-num text-[11px] ${
              categoryFilter === 'all' ? 'hig-filter-pill-active' : ''
            }`}
          >
            全部 ({displayedTotal})
          </button>
          {CANONICAL_CATEGORIES.map((cat) => {
            const cnt =
              viewMode === 'single'
                ? Object.values(activeAccount?.items[cat] ?? {}).reduce(
                    (s, v) => s + (v > 0 ? v : 0),
                    0,
                  )
                : ([1, 2, 3, 4, 5] as SquadSlotNumber[]).reduce(
                    (sum, s) =>
                      sum +
                      Object.values(inventory.accounts[s]?.items[cat] ?? {}).reduce(
                        (a, b) => a + (b > 0 ? b : 0),
                        0,
                      ),
                    0,
                  );
            const active = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`hig-filter-pill hig-num text-[11px] ${
                  active ? 'hig-filter-pill-active' : ''
                }`}
              >
                {formatCategoryDisplay(cat)} ({cnt})
              </button>
            );
          })}
        </div>
      </div>

      {/* Collapsible Manual Item Entry Drawer */}
      {manualOpen && (
        <div
          className="hig-well relative z-30 p-3.5 space-y-3"
          style={{ borderColor: `${activeMeta.accentColor}55` }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-[#007aff] dark:text-[#0a84ff]" />
              手动录入规范物品（102 项全量目录）
            </span>
            <button
              type="button"
              onClick={() => setManualOpen(false)}
              className="app-muted hover:text-current p-0.5 rounded-full"
              aria-label="收起手动录入"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <CatalogItemPicker
            catalog={catalog}
            category={manualCategory}
            value={manualItemName}
            compact
            onChange={(nextCat, nextName) => {
              setManualCategory(nextCat);
              setManualItemName(nextName);
            }}
          />

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {viewMode === 'all' && (
              <select
                value={manualTargetSlot}
                onChange={(e) =>
                  setManualTargetSlot(Number(e.target.value) as SquadSlotNumber)
                }
                className="hig-input py-1.5 pl-2.5 pr-8 text-xs"
                aria-label="选择录入目标账号"
              >
                {SQUAD_INVENTORY_SLOTS.map((s) => (
                  <option key={s.slot} value={s.slot}>
                    {s.shortBadge} · {s.characterName}
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1.5">
              <span className="app-muted font-medium">数量</span>
              <input
                type="number"
                min={1}
                max={999}
                value={manualQty}
                onChange={(e) =>
                  setManualQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manualItemName.trim()) {
                    e.preventDefault();
                    void handleManualSubmit();
                  }
                }}
                className="hig-input w-16 py-1.5 text-xs font-mono text-center hig-num"
              />
            </div>

            <button
              type="button"
              disabled={!manualItemName.trim() || submittingManual}
              onClick={() => void handleManualSubmit()}
              className="hig-btn hig-btn-primary hig-btn-sm ml-auto"
            >
              {submittingManual ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              加入{' '}
              {viewMode === 'single'
                ? activeMeta.shortBadge
                : getSquadSlotMeta(manualTargetSlot).shortBadge}
            </button>
          </div>
        </div>
      )}

      {/* Inventory Content: Single Account vs All-5 Summary */}
      {viewMode === 'single' ? (
        <div className="space-y-3">
          {singleGrouped.every((g) => g.entries.length === 0) ? (
            <div className="hig-well p-6 text-center space-y-1.5 text-xs">
              <div className="font-bold">
                {searchQuery
                  ? `「${activeMeta.shortBadge}」中未搜到含「${searchQuery}」的库存`
                  : `「${activeMeta.shortBadge} ${activeMeta.characterName}」暂无库存记录`}
              </div>
              <p className="hig-caption">
                {searchQuery
                  ? '可清空搜索词或切换「全部汇总」查看其他账号。'
                  : '直接按 ⌘V 粘贴该号的游戏仓库截图，或点击上方「手动录入」。'}
              </p>
            </div>
          ) : (
            singleGrouped.map((group) => {
              if (group.entries.length === 0 && categoryFilter === 'all') return null;
              const isConfirmingCat =
                confirmClearTarget?.scope === 'category' &&
                confirmClearTarget.category === group.category;

              return (
                <div key={group.category} className="hig-inset-group">
                  <div className="hig-inset-header px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="font-semibold flex items-center gap-2">
                      <span>{group.displayName}</span>
                      <span className="text-[11px] app-muted hig-num">
                        {group.entries.length} 种 · {group.total} 件
                      </span>
                    </div>

                    {group.rawCount > 0 && (
                      <div className="flex items-center gap-1.5">
                        {isConfirmingCat ? (
                          <>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleExecuteClear()}
                              className="px-2 py-0.5 rounded-full bg-[#ff3b30] text-white text-[10.5px] font-bold hover:opacity-90"
                            >
                              确认清空
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmClearTarget(null)}
                              className="px-2 py-0.5 rounded-full hig-well text-[10.5px] app-muted"
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmClearTarget({
                                scope: 'category',
                                category: group.category,
                              })
                            }
                            className="text-[11px] app-muted hover:text-[#ff3b30] dark:hover:text-[#ff453a] transition-colors font-medium"
                          >
                            清空
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {group.entries.length === 0 ? (
                    <div className="px-3.5 py-3.5 text-center text-xs app-muted">
                      此分类暂无匹配物品
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto">
                      {group.entries.map(([itemName, qty]) => {
                        const rowKey = `${activeSlot}|${group.category}|${itemName}`;
                        const busy = busyKey === rowKey;
                        const vacant = isItemVacant(group.category, itemName);

                        return (
                          <div
                            key={rowKey}
                            className={`hig-inset-row px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-xs ${
                              vacant ? 'hig-inset-row-sellable' : ''
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <ItemIcon
                                category={group.category}
                                itemName={itemName}
                                size="sm"
                                highlight={vacant ? 'sellable' : 'none'}
                                className="shrink-0"
                              />
                              <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                <span className="font-semibold text-[13px] truncate">
                                  {itemName}
                                </span>
                                {vacant && (
                                  <span className="hig-pill hig-pill-green text-[10px] py-0 px-1.5 shrink-0">
                                    <Flame className="h-2.5 w-2.5 text-[#ff9500] dark:text-[#ff9f0a]" />
                                    空位可卖
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <div className="hig-stepper">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runItemAction(rowKey, () =>
                                      onAdjustItem(activeSlot, group.category, itemName, -1),
                                    )
                                  }
                                  className="hig-stepper-btn"
                                  title="库存 -1"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="w-7 text-center font-bold hig-num text-[12.5px]">
                                  {busy ? (
                                    <Loader2 className="h-3 w-3 animate-spin mx-auto" />
                                  ) : (
                                    qty
                                  )}
                                </span>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runItemAction(rowKey, () =>
                                      onAdjustItem(activeSlot, group.category, itemName, 1),
                                    )
                                  }
                                  className="hig-stepper-btn"
                                  title="库存 +1"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>

                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runItemAction(rowKey, () =>
                                    onDeleteItem(activeSlot, group.category, itemName),
                                  )
                                }
                                className="h-7 w-7 rounded-lg flex items-center justify-center text-[#ff3b30] dark:text-[#ff453a] hover:bg-[#ff3b30]/[0.12] transition-colors disabled:opacity-50"
                                title="删除此物品库存"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Footer: Last Updated & Clear Current Account */}
          <div
            className="pt-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: 'var(--hig-inset-divider)' }}
          >
            <span className="app-muted hig-num">
              {activeAccount?.updatedAt
                ? `最近更新：${formatDateTime(activeAccount.updatedAt)}`
                : '该账号尚未录入截图'}
            </span>

            {(activeAccount?.totalCount ?? 0) > 0 && (
              <div className="flex items-center gap-1.5">
                {confirmClearTarget?.scope === 'slot' ? (
                  <>
                    <span className="text-[#ff3b30] dark:text-[#ff453a] font-semibold">
                      确认清空 {activeMeta.shortBadge}？
                    </span>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleExecuteClear()}
                      className="px-2.5 py-0.5 rounded-full bg-[#ff3b30] text-white font-bold hover:opacity-90"
                    >
                      确认清空
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTarget(null)}
                      className="px-2 py-0.5 rounded-full hig-well app-muted"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTarget({ scope: 'slot' })}
                    className="inline-flex items-center gap-1 text-[#ff3b30] dark:text-[#ff453a] hover:underline font-medium"
                  >
                    <Trash2 className="h-3 w-3" />
                    清空当前账号
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* All-5 Accounts Aggregated Summary Mode */
        <div className="space-y-3">
          {allGrouped.every((g) => g.rows.length === 0) ? (
            <div className="hig-well p-6 text-center text-xs app-muted">
              {searchQuery
                ? `五开全部账号中未搜到含「${searchQuery}」的库存。`
                : '五开全部账号目前均无库存记录。按 1–5 切号并 ⌘V 粘贴仓库截图即可快速录入。'}
            </div>
          ) : (
            allGrouped.map((group) => {
              if (group.rows.length === 0 && categoryFilter === 'all') return null;
              return (
                <div key={group.category} className="hig-inset-group">
                  <div className="hig-inset-header px-3.5 py-2 flex items-center justify-between text-xs font-semibold">
                    <span>{group.displayName}</span>
                    <span className="text-[11px] app-muted hig-num">
                      {group.rows.length} 种 · 共 {group.total} 件
                    </span>
                  </div>

                  {group.rows.length === 0 ? (
                    <div className="px-3.5 py-3.5 text-center text-xs app-muted">
                      此分类暂无匹配物品
                    </div>
                  ) : (
                    <div className="max-h-80 overflow-y-auto">
                      {group.rows.map((row) => {
                        const vacant = isItemVacant(group.category, row.itemName);
                        return (
                          <div
                            key={`${group.category}-${row.itemName}`}
                            className={`hig-inset-row px-3.5 py-2.5 flex items-start gap-2.5 text-xs ${
                              vacant ? 'hig-inset-row-sellable' : ''
                            }`}
                          >
                            <ItemIcon
                              category={group.category}
                              itemName={row.itemName}
                              size="sm"
                              highlight={vacant ? 'sellable' : 'none'}
                              className="shrink-0 mt-0.5"
                            />

                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-semibold text-[13px] truncate">
                                    {row.itemName}
                                  </span>
                                  {vacant && (
                                    <span className="hig-pill hig-pill-green text-[10px] py-0 px-1.5 shrink-0">
                                      <Flame className="h-2.5 w-2.5 text-[#ff9500] dark:text-[#ff9f0a]" />
                                      空位可卖
                                    </span>
                                  )}
                                </div>
                                <span className="hig-pill hig-pill-neutral hig-num font-bold shrink-0">
                                  共 {row.total}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {row.holders.map((holder) => {
                                  const meta = getSquadSlotMeta(holder.slot);
                                  const chipKey = `${holder.slot}|${group.category}|${row.itemName}`;
                                  const busy = busyKey === chipKey;
                                  return (
                                    <div
                                      key={chipKey}
                                      className="inline-flex items-center rounded-full text-[11px] overflow-hidden"
                                      style={{
                                        backgroundColor: `${meta.accentColor}16`,
                                        border: `0.5px solid ${meta.accentColor}48`,
                                      }}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onSelectSlot(holder.slot);
                                          setViewMode('single');
                                        }}
                                        className={`pl-2 pr-1.5 py-0.5 font-semibold hover:opacity-80 ${meta.accentTextClass}`}
                                        title={`点击切至 ${meta.displayTitle}`}
                                      >
                                        {meta.shortBadge}{' '}
                                        <span className="hig-num font-bold">
                                          ×{holder.quantity}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void runItemAction(chipKey, () =>
                                            onAdjustItem(
                                              holder.slot,
                                              group.category,
                                              row.itemName,
                                              -1,
                                            ),
                                          )
                                        }
                                        className="px-1.5 py-0.5 border-l hover:bg-black/10 dark:hover:bg-white/10 transition-colors font-semibold"
                                        style={{ borderColor: `${meta.accentColor}36` }}
                                        title={`${meta.shortBadge} 库存 -1`}
                                      >
                                        -1
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void runItemAction(chipKey, () =>
                                            onAdjustItem(
                                              holder.slot,
                                              group.category,
                                              row.itemName,
                                              1,
                                            ),
                                          )
                                        }
                                        className="px-1.5 py-0.5 border-l hover:bg-black/10 dark:hover:bg-white/10 transition-colors font-semibold"
                                        style={{ borderColor: `${meta.accentColor}36` }}
                                        title={`${meta.shortBadge} 库存 +1`}
                                      >
                                        +1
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
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
