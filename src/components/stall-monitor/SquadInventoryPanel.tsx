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
    <section className="stall-glass-card p-5 space-y-4">
      {/* Header & View Mode Switch */}
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Package className="h-4 w-4 text-blue-500 shrink-0" />
            <span>五开仓库库存管理</span>
          </h2>
          <p className="text-xs app-muted mt-0.5">
            {viewMode === 'single' ? (
              <span className="inline-flex items-center gap-1.5 flex-wrap">
                <span>当前查看：</span>
                <span
                  className="font-bold"
                  style={{ color: activeMeta.accentColor }}
                >
                  {activeMeta.displayTitle}
                </span>
                <span>· {activeAccount?.totalCount ?? 0} 件</span>
              </span>
            ) : (
              <span>
                五开全部账号汇总 · 共{' '}
                <strong className="font-mono" style={{ color: 'var(--app-text)' }}>
                  {inventory.totalItems}
                </strong>{' '}
                件库存
              </span>
            )}
          </p>
        </div>

        {/* Segmented toggle: Current Account vs All 5 Summary */}
        <div
          className="inline-flex rounded-lg border p-0.5 text-xs shrink-0 stall-glass-panel"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <button
            type="button"
            onClick={() => {
              setViewMode('single');
              setConfirmClearTarget(null);
            }}
            className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
              viewMode === 'single'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'app-muted hover:text-current'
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
            className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 transition-colors ${
              viewMode === 'all'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'app-muted hover:text-current'
            }`}
          >
            <Users className="h-3 w-3" />
            全部五开汇总
          </button>
        </div>
      </div>

      {/* Quick Search + Category Filter + Manual Add Button */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="h-3.5 w-3.5 app-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索库存物品名称…"
              className="app-input w-full pl-8 pr-7 py-1.5 text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 app-muted hover:text-current"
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
            className={
              manualOpen
                ? 'app-btn-primary py-1.5 px-2.5 text-xs shrink-0'
                : 'app-btn-secondary py-1.5 px-2.5 text-xs shrink-0'
            }
          >
            <Plus className="h-3.5 w-3.5" />
            手动录入物品
          </button>
        </div>

        {/* Category filter tabs */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
              categoryFilter === 'all'
                ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                : 'stall-glass-panel app-muted hover:text-current'
            }`}
          >
            全部分类 ({displayedTotal})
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
                className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
                  active
                    ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                    : 'stall-glass-panel app-muted hover:text-current'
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
          className="stall-glass-panel p-3.5 space-y-2.5 border"
          style={{ borderColor: `${activeMeta.accentColor}66` }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-blue-500" />
              手动录入规范物品（102 项全量目录）
            </span>
            <button
              type="button"
              onClick={() => setManualOpen(false)}
              className="app-muted hover:text-current"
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
                className="app-input py-1.5 px-2 text-xs"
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
              <span className="app-muted">数量</span>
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
                className="app-input w-16 py-1.5 text-xs font-mono text-center tabular-nums"
              />
            </div>

            <button
              type="button"
              disabled={!manualItemName.trim() || submittingManual}
              onClick={() => void handleManualSubmit()}
              className="app-btn-primary py-1.5 px-3 text-xs ml-auto"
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
            <div className="stall-glass-panel p-6 text-center space-y-2 text-xs">
              <div className="font-semibold">
                {searchQuery
                  ? `「${activeMeta.shortBadge}」中未搜到含「${searchQuery}」的库存`
                  : `「${activeMeta.shortBadge} ${activeMeta.characterName}」暂无库存记录`}
              </div>
              <p className="app-muted">
                {searchQuery
                  ? '可清空搜索词或切换「全部五开汇总」查看其他账号。'
                  : '直接按 ⌘V 粘贴该号的游戏仓库截图，或点击上方「手动录入物品」。'}
              </p>
            </div>
          ) : (
            singleGrouped.map((group) => {
              if (group.entries.length === 0 && categoryFilter === 'all') return null;
              const isConfirmingCat =
                confirmClearTarget?.scope === 'category' &&
                confirmClearTarget.category === group.category;

              return (
                <div
                  key={group.category}
                  className="rounded-xl border overflow-hidden"
                  style={{ borderColor: 'var(--app-border)' }}
                >
                  <div
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs border-b"
                    style={{
                      backgroundColor: 'var(--app-panel)',
                      borderColor: 'var(--app-border)',
                    }}
                  >
                    <div className="font-semibold flex items-center gap-1.5">
                      <span>{group.displayName}</span>
                      <span className="text-[11px] font-mono app-muted tabular-nums">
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
                              className="px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold hover:bg-red-500"
                            >
                              确认清空
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmClearTarget(null)}
                              className="px-1.5 py-0.5 rounded app-panel text-[10px] app-muted"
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
                            className="text-[11px] app-muted hover:text-red-500 transition-colors"
                          >
                            清空此分类
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {group.entries.length === 0 ? (
                    <div className="px-3 py-3 text-center text-xs app-muted">
                      此分类暂无匹配物品
                    </div>
                  ) : (
                    <div
                      className="divide-y max-h-64 overflow-y-auto"
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      {group.entries.map(([itemName, qty]) => {
                        const rowKey = `${activeSlot}|${group.category}|${itemName}`;
                        const busy = busyKey === rowKey;
                        const vacant = isItemVacant(group.category, itemName);

                        return (
                          <div
                            key={rowKey}
                            className={`px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                              vacant ? 'bg-emerald-500/[0.08]' : 'hover:bg-slate-500/5'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold truncate">{itemName}</span>
                              {vacant && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 shrink-0">
                                  <Flame className="h-2.5 w-2.5 text-amber-500" />
                                  空位可卖
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runItemAction(rowKey, () =>
                                    onAdjustItem(activeSlot, group.category, itemName, -1),
                                  )
                                }
                                className="h-6 w-6 rounded border flex items-center justify-center hover:bg-slate-500/15 transition-colors disabled:opacity-50"
                                style={{ borderColor: 'var(--app-border)' }}
                                title="库存 -1"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="w-7 text-center font-mono font-bold tabular-nums">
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
                                className="h-6 w-6 rounded border flex items-center justify-center hover:bg-slate-500/15 transition-colors disabled:opacity-50"
                                style={{ borderColor: 'var(--app-border)' }}
                                title="库存 +1"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runItemAction(rowKey, () =>
                                    onDeleteItem(activeSlot, group.category, itemName),
                                  )
                                }
                                className="h-6 w-6 rounded flex items-center justify-center text-red-500 hover:bg-red-500/15 transition-colors ml-0.5 disabled:opacity-50"
                                title="删除此物品库存"
                              >
                                <Trash2 className="h-3 w-3" />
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
            style={{ borderColor: 'var(--app-border)' }}
          >
            <span className="app-muted">
              {activeAccount?.updatedAt
                ? `最近更新：${formatDateTime(activeAccount.updatedAt)}`
                : '该账号尚未录入截图'}
            </span>

            {(activeAccount?.totalCount ?? 0) > 0 && (
              <div className="flex items-center gap-1.5">
                {confirmClearTarget?.scope === 'slot' ? (
                  <>
                    <span className="text-red-500 font-semibold">
                      确认清空 {activeMeta.shortBadge} 全部库存？
                    </span>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleExecuteClear()}
                      className="px-2 py-0.5 rounded bg-red-600 text-white font-bold hover:bg-red-500"
                    >
                      确认清空
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTarget(null)}
                      className="px-2 py-0.5 rounded app-panel app-muted"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTarget({ scope: 'slot' })}
                    className="inline-flex items-center gap-1 text-red-500 hover:underline font-medium"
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
            <div className="stall-glass-panel p-6 text-center text-xs app-muted">
              {searchQuery
                ? `五开全部账号中未搜到含「${searchQuery}」的库存。`
                : '五开全部账号目前均无库存记录。按 1–5 切号并 ⌘V 粘贴仓库截图即可快速录入。'}
            </div>
          ) : (
            allGrouped.map((group) => {
              if (group.rows.length === 0 && categoryFilter === 'all') return null;
              return (
                <div
                  key={group.category}
                  className="rounded-xl border overflow-hidden"
                  style={{ borderColor: 'var(--app-border)' }}
                >
                  <div
                    className="px-3 py-2 flex items-center justify-between text-xs font-semibold border-b"
                    style={{
                      backgroundColor: 'var(--app-panel)',
                      borderColor: 'var(--app-border)',
                    }}
                  >
                    <span>{group.displayName}</span>
                    <span className="text-[11px] font-mono app-muted tabular-nums">
                      {group.rows.length} 种 · 共 {group.total} 件
                    </span>
                  </div>

                  {group.rows.length === 0 ? (
                    <div className="px-3 py-3 text-center text-xs app-muted">
                      此分类暂无匹配物品
                    </div>
                  ) : (
                    <div
                      className="divide-y max-h-72 overflow-y-auto"
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      {group.rows.map((row) => {
                        const vacant = isItemVacant(group.category, row.itemName);
                        return (
                          <div
                            key={`${group.category}-${row.itemName}`}
                            className={`px-3 py-2 space-y-1.5 text-xs ${
                              vacant ? 'bg-emerald-500/[0.08]' : 'hover:bg-slate-500/5'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-semibold truncate">{row.itemName}</span>
                                {vacant && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 shrink-0">
                                    <Flame className="h-2.5 w-2.5 text-amber-500" />
                                    空位可卖
                                  </span>
                                )}
                              </div>
                              <span className="font-mono font-bold tabular-nums app-secondary shrink-0">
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
                                    className={`inline-flex items-center rounded-md border text-[11px] overflow-hidden ${meta.accentBgClass} ${meta.accentBorderClass}`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onSelectSlot(holder.slot);
                                        setViewMode('single');
                                      }}
                                      className={`px-1.5 py-0.5 font-semibold hover:opacity-80 ${meta.accentTextClass}`}
                                      title={`点击切至 ${meta.displayTitle}`}
                                    >
                                      {meta.shortBadge} ×{holder.quantity}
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
                                      className="px-1.5 py-0.5 border-l hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                                      style={{ borderColor: `${meta.accentColor}40` }}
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
                                      className="px-1.5 py-0.5 border-l hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                                      style={{ borderColor: `${meta.accentColor}40` }}
                                      title={`${meta.shortBadge} 库存 +1`}
                                    >
                                      +1
                                    </button>
                                  </div>
                                );
                              })}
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
