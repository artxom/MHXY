import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Layers,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  ScanSearch,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  InventoryApplyMode,
  InventoryItemPatch,
  InventoryParsedCell,
  InventoryParseResult,
  LearnInventoryTemplateInput,
  LearnInventoryTemplateResult,
  SquadSlotNumber,
  StallCatalogDto,
  StallCategoryName,
} from '@shared/types';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { CatalogItemPicker } from './CatalogItemPicker';
import { formatCategoryDisplay } from './previewData';

interface EditableSummaryRow {
  key: string;
  category: StallCategoryName;
  itemName: string;
  quantity: number;
  slotCount: number;
  minConfidence?: number;
  source: 'auto' | 'reviewed' | 'manual';
}

interface ReviewCellState {
  cellKey: string;
  selectedCategory: StallCategoryName;
  selectedItemName: string;
  quantity: number;
  rememberTemplate: boolean;
  userTouchedRemember: boolean;
  decision: 'pending' | 'confirmed' | 'skipped';
  learning: boolean;
  learnedText?: string;
  confirmedItem?: {
    category: StallCategoryName;
    itemName: string;
    quantity: number;
  };
}

interface InventoryParseReviewPanelProps {
  result: InventoryParseResult;
  sourceImageDataUrl?: string | null;
  activeSlot: SquadSlotNumber;
  catalog: StallCatalogDto;
  committing: boolean;
  onLearnTemplate: (
    input: LearnInventoryTemplateInput,
  ) => Promise<LearnInventoryTemplateResult>;
  onCommit: (
    mode: InventoryApplyMode,
    category: StallCategoryName | undefined,
    items: InventoryItemPatch[],
  ) => Promise<void>;
  onClose: () => void;
}

function getCellKey(cell: InventoryParsedCell, idx: number): string {
  return `${cell.grid}-${cell.row}-${cell.col}-${cell.slotIndex}-${idx}`;
}

function formatGridLabel(grid: InventoryParsedCell['grid']): string {
  if (grid === 'warehouse') return '仓库';
  if (grid === 'bag') return '包裹';
  return '局部截图';
}

function defaultRememberForCategory(category: StallCategoryName): boolean {
  return category === '低级内丹' || category === '法宝';
}

function buildInitialEditableItems(result: InventoryParseResult): EditableSummaryRow[] {
  const matchedCells = result.cells.filter(
    (c) => c.status === 'matched' && !c.needsReview && c.category && c.itemName,
  );

  if (matchedCells.length > 0) {
    const map = new Map<string, EditableSummaryRow>();
    for (const cell of matchedCells) {
      const cat = cell.category!;
      const name = cell.itemName!;
      const key = `${cat}::${name}`;
      const qty = Math.max(1, Math.floor(cell.quantity || 1));
      const prev = map.get(key);
      if (prev) {
        prev.quantity += qty;
        prev.slotCount += 1;
        prev.minConfidence =
          prev.minConfidence !== undefined
            ? Math.min(prev.minConfidence, cell.confidence)
            : cell.confidence;
      } else {
        map.set(key, {
          key,
          category: cat,
          itemName: name,
          quantity: qty,
          slotCount: 1,
          minConfidence: cell.confidence,
          source: 'auto',
        });
      }
    }
    return Array.from(map.values());
  }

  // Fallback when cells are omitted but summary is provided
  if (result.cells.length === 0 && result.summary.length > 0) {
    return result.summary.map((item) => ({
      key: `${item.category}::${item.itemName}`,
      category: item.category,
      itemName: item.itemName,
      quantity: Math.max(1, Math.floor(item.quantity || 1)),
      slotCount: item.slotCount,
      minConfidence: item.minConfidence,
      source: 'auto',
    }));
  }

  return [];
}

function buildInitialReviewMap(
  result: InventoryParseResult,
): Record<string, ReviewCellState> {
  const map: Record<string, ReviewCellState> = {};
  result.cells.forEach((cell, idx) => {
    if (!cell.needsReview) return;
    const cellKey = getCellKey(cell, idx);
    const defaultCat: StallCategoryName =
      cell.category ??
      cell.candidates[0]?.category ??
      result.detectedCategory ??
      '低级内丹';
    const defaultItem = cell.itemName ?? cell.candidates[0]?.itemName ?? '';
    map[cellKey] = {
      cellKey,
      selectedCategory: defaultCat,
      selectedItemName: defaultItem,
      quantity: Math.max(1, Math.floor(cell.quantity || 1)),
      rememberTemplate: defaultRememberForCategory(defaultCat),
      userTouchedRemember: false,
      decision: 'pending',
      learning: false,
    };
  });
  return map;
}

export function InventoryParseReviewPanel({
  result,
  sourceImageDataUrl,
  activeSlot,
  catalog,
  committing,
  onLearnTemplate,
  onCommit,
  onClose,
}: InventoryParseReviewPanelProps) {
  const activeMeta = getSquadSlotMeta(activeSlot);

  const [editableItems, setEditableItems] = useState<EditableSummaryRow[]>(() =>
    buildInitialEditableItems(result),
  );
  const [reviewMap, setReviewMap] = useState<Record<string, ReviewCellState>>(() =>
    buildInitialReviewMap(result),
  );
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [showAddInline, setShowAddInline] = useState(false);
  const [manualCategory, setManualCategory] = useState<StallCategoryName>(
    result.detectedCategory ?? '低级兽诀',
  );
  const [manualItemName, setManualItemName] = useState('');
  const [manualQty, setManualQty] = useState(1);

  // Re-initialize whenever a fresh parse result arrives
  useEffect(() => {
    setEditableItems(buildInitialEditableItems(result));
    setReviewMap(buildInitialReviewMap(result));
    setIgnoredOpen(false);
    setShowAddInline(false);
    setManualCategory(result.detectedCategory ?? '低级兽诀');
    setManualItemName('');
    setManualQty(1);
  }, [result]);

  const reviewCells = useMemo(
    () =>
      result.cells
        .map((cell, idx) => ({ cell, cellKey: getCellKey(cell, idx) }))
        .filter((entry) => entry.cell.needsReview),
    [result.cells],
  );

  const ignoredCells = useMemo(
    () =>
      result.cells
        .map((cell, idx) => ({ cell, cellKey: getCellKey(cell, idx) }))
        .filter((entry) => entry.cell.status === 'ignored_non_target'),
    [result.cells],
  );

  const pendingReviewCount = useMemo(
    () =>
      reviewCells.filter(
        ({ cellKey }) => (reviewMap[cellKey]?.decision ?? 'pending') === 'pending',
      ).length,
    [reviewCells, reviewMap],
  );

  const mergeIntoEditable = (
    category: StallCategoryName,
    itemName: string,
    deltaQty: number,
    source: 'reviewed' | 'manual',
  ) => {
    const key = `${category}::${itemName}`;
    setEditableItems((prev) => {
      const idx = prev.findIndex((row) => row.key === key);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + deltaQty;
        if (nextQty <= 0) {
          return prev.filter((_, i) => i !== idx);
        }
        const clone = [...prev];
        clone[idx] = {
          ...clone[idx],
          quantity: nextQty,
          slotCount: Math.max(1, clone[idx].slotCount + (deltaQty > 0 ? 1 : -1)),
        };
        return clone;
      }
      if (deltaQty <= 0) return prev;
      return [
        ...prev,
        {
          key,
          category,
          itemName,
          quantity: deltaQty,
          slotCount: 1,
          source,
        },
      ];
    });
  };

  const updateReviewCell = (
    cellKey: string,
    updater: (prev: ReviewCellState) => ReviewCellState,
  ) => {
    setReviewMap((prev) => {
      const existing = prev[cellKey];
      if (!existing) return prev;
      return { ...prev, [cellKey]: updater(existing) };
    });
  };

  const handleConfirmReviewCell = async (
    cell: InventoryParsedCell,
    cellKey: string,
  ) => {
    const state = reviewMap[cellKey];
    if (!state || !state.selectedItemName.trim()) return;

    const qty = Math.max(1, Math.floor(state.quantity || 1));
    let learnedText: string | undefined;

    if (state.rememberTemplate && cell.cropDataUrl) {
      updateReviewCell(cellKey, (prev) => ({ ...prev, learning: true }));
      try {
        const res = await onLearnTemplate({
          category: state.selectedCategory,
          itemName: state.selectedItemName,
          imageDataUrl: cell.cropDataUrl,
        });
        if (res.ok) {
          learnedText =
            res.templateCount !== undefined
              ? `已记住模板（累计 ${res.templateCount} 个）`
              : '已记住图标模板';
        } else {
          learnedText = `模板学习未成功：${res.error || '请稍后重试'}`;
        }
      } finally {
        updateReviewCell(cellKey, (prev) => ({ ...prev, learning: false }));
      }
    }

    mergeIntoEditable(state.selectedCategory, state.selectedItemName, qty, 'reviewed');
    updateReviewCell(cellKey, (prev) => ({
      ...prev,
      decision: 'confirmed',
      learning: false,
      learnedText: learnedText ?? prev.learnedText,
      confirmedItem: {
        category: prev.selectedCategory,
        itemName: prev.selectedItemName,
        quantity: qty,
      },
    }));
  };

  const handleUndoReviewCell = (cellKey: string) => {
    const state = reviewMap[cellKey];
    if (!state) return;
    if (state.decision === 'confirmed' && state.confirmedItem) {
      mergeIntoEditable(
        state.confirmedItem.category,
        state.confirmedItem.itemName,
        -state.confirmedItem.quantity,
        'reviewed',
      );
    }
    updateReviewCell(cellKey, (prev) => ({
      ...prev,
      decision: 'pending',
      confirmedItem: undefined,
    }));
  };

  const handleAdjustSummaryRow = (key: string, delta: number) => {
    setEditableItems((prev) =>
      prev
        .map((row) =>
          row.key === key ? { ...row, quantity: row.quantity + delta } : row,
        )
        .filter((row) => row.quantity > 0),
    );
  };

  const handleRemoveSummaryRow = (key: string) => {
    setEditableItems((prev) => prev.filter((row) => row.key !== key));
  };

  const handleAddManualRow = () => {
    if (!manualItemName.trim()) return;
    mergeIntoEditable(
      manualCategory,
      manualItemName.trim(),
      Math.max(1, Math.floor(manualQty || 1)),
      'manual',
    );
    setManualItemName('');
    setManualQty(1);
    setShowAddInline(false);
  };

  // Detect whether all editable items fall into a single category for replace_category mode
  const uniqueCategories = useMemo(() => {
    const set = new Set<StallCategoryName>();
    for (const row of editableItems) {
      set.add(row.category);
    }
    return Array.from(set);
  }, [editableItems]);

  const replaceTargetCategory: StallCategoryName | null =
    uniqueCategories.length === 1
      ? uniqueCategories[0]
      : uniqueCategories.length === 0 && result.detectedCategory
        ? result.detectedCategory
        : null;

  const totalUnits = editableItems.reduce((sum, row) => sum + row.quantity, 0);

  const buildCommitPatches = (): InventoryItemPatch[] =>
    editableItems.map((row) => ({
      category: row.category,
      itemName: row.itemName,
      quantity: row.quantity,
    }));

  if (!result.ok) {
    return (
      <section className="stall-glass-card p-5 border-red-500/45 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 text-red-600 dark:text-red-400">
            <XCircle className="h-5 w-5 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold">仓库截图识别失败</h3>
              <p className="text-xs mt-1 break-words opacity-90">
                {result.error || '未能解析该图片，请确认截图包含梦幻西游仓库格子后重试。'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="app-btn-secondary py-1 px-2 text-xs shrink-0"
          >
            <X className="h-3.5 w-3.5" />
            关闭
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="stall-glass-card p-5 space-y-4 border-2"
      style={{ borderColor: `${activeMeta.accentColor}88` }}
    >
      {/* Header & Detection Metadata */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          {sourceImageDataUrl ? (
            <img
              src={sourceImageDataUrl}
              alt="已粘贴的仓库截图缩略图"
              className="h-14 w-24 rounded-lg object-cover border shrink-0 bg-slate-950/80"
              style={{ borderColor: 'var(--app-border)' }}
            />
          ) : (
            <div
              className="h-12 w-12 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: `${activeMeta.accentColor}1a`,
                borderColor: `${activeMeta.accentColor}55`,
                color: activeMeta.accentColor,
              }}
            >
              <ScanSearch className="h-5 w-5" />
            </div>
          )}

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold">仓库截图识别校对</h3>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold border"
                style={{
                  backgroundColor: `${activeMeta.accentColor}1a`,
                  borderColor: `${activeMeta.accentColor}55`,
                  color: activeMeta.accentColor,
                }}
              >
                写入目标：{activeMeta.shortBadge} {activeMeta.characterName}
              </span>
              {result.detectedCategory && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30">
                  识别分类：{formatCategoryDisplay(result.detectedCategory)}
                </span>
              )}
              {result.warehouseTabText && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono stall-glass-panel app-secondary">
                  页签「{result.warehouseTabText}」
                </span>
              )}
              {result.paginationText && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono stall-glass-panel app-secondary">
                  页码 {result.paginationText}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] app-muted">
              <span>
                扫描 <strong className="font-mono" style={{ color: 'var(--app-text)' }}>{result.stats.occupiedCells}</strong>/{result.stats.totalCellsScanned} 格
              </span>
              <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                自动命中 {result.stats.matchedCells} 格
              </span>
              {reviewCells.length > 0 && (
                <span className="text-amber-600 dark:text-amber-400 font-semibold">
                  待人工确认 {pendingReviewCount}/{reviewCells.length} 格
                </span>
              )}
              {ignoredCells.length > 0 && (
                <span>已忽略非目标 {ignoredCells.length} 格</span>
              )}
              <span className="font-mono">耗时 {result.elapsedMs}ms</span>
              <span className="app-muted">
                （按 1–5 可随时修正写入账号，无需重新粘贴）
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="app-btn-secondary py-1.5 px-2.5 text-xs shrink-0"
          title="关闭识别面板"
        >
          <X className="h-3.5 w-3.5" />
          放弃本次
        </button>
      </div>

      {/* Warnings Strip */}
      {result.warnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 space-y-1">
          {result.warnings.map((warn, i) => (
            <div key={i} className="flex items-start gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-500" />
              <span>{warn}</span>
            </div>
          ))}
        </div>
      )}

      {/* Needs Review Cells (low_confidence / unrecognized) + 1-Click Icon Learning */}
      {reviewCells.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
              <Sparkles className="h-4 w-4 text-amber-500" />
              低置信度 / 未识别格子校对（支持一键学习图标模板）
            </div>
            <span className="text-[11px] app-muted">
              {pendingReviewCount > 0
                ? `还有 ${pendingReviewCount} 格待确认`
                : '全部待核对格子已处理完成'}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {reviewCells.map(({ cell, cellKey }) => {
              const state = reviewMap[cellKey];
              if (!state) return null;
              const isConfirmed = state.decision === 'confirmed';
              const isSkipped = state.decision === 'skipped';
              const isStackable = state.selectedCategory === '法宝';

              return (
                <div
                  key={cellKey}
                  className={`rounded-xl border p-3.5 transition-all space-y-3 ${
                    isConfirmed
                      ? 'border-emerald-500/45 bg-emerald-500/10'
                      : isSkipped
                        ? 'opacity-60 stall-glass-panel'
                        : 'border-amber-500/45 bg-amber-500/5'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {/* Cropped cell thumbnail */}
                    <div
                      className="h-16 w-16 rounded-lg border bg-slate-950/85 flex items-center justify-center overflow-hidden shrink-0"
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      {cell.cropDataUrl ? (
                        <img
                          src={cell.cropDataUrl}
                          alt={`第${cell.row + 1}行第${cell.col + 1}列图标`}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="text-[10px] text-slate-400">无图</span>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-bold">
                            {formatGridLabel(cell.grid)} 第{cell.row + 1}行 · 第{cell.col + 1}列
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                              cell.status === 'low_confidence'
                                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40'
                                : 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/35'
                            }`}
                          >
                            {cell.status === 'low_confidence'
                              ? `低置信 ${Math.round(cell.confidence * 100)}%`
                              : '未识别'}
                          </span>
                        </div>

                        {(isConfirmed || isSkipped) && (
                          <button
                            type="button"
                            onClick={() => handleUndoReviewCell(cellKey)}
                            className="inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 hover:underline font-medium"
                          >
                            <RotateCcw className="h-3 w-3" />
                            撤销
                          </button>
                        )}
                      </div>

                      {(cell.rawOcrText || cell.rawQuantityText) && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] app-muted font-mono">
                          {cell.rawOcrText && <span>OCR: 「{cell.rawOcrText}」</span>}
                          {cell.rawQuantityText && <span>角标数: {cell.rawQuantityText}</span>}
                        </div>
                      )}

                      {isConfirmed && state.confirmedItem ? (
                        <div className="text-xs text-emerald-700 dark:text-emerald-300 space-y-1">
                          <div className="flex items-center gap-1.5 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            已加入：{state.confirmedItem.itemName}（
                            {formatCategoryDisplay(state.confirmedItem.category)}）×{' '}
                            {state.confirmedItem.quantity}
                          </div>
                          {state.learnedText && (
                            <div className="text-[11px] flex items-center gap-1 opacity-90">
                              <BookmarkCheck className="h-3 w-3 shrink-0" />
                              {state.learnedText}
                            </div>
                          )}
                        </div>
                      ) : isSkipped ? (
                        <div className="text-xs app-muted">已忽略此格（不会写入库存）</div>
                      ) : (
                        <>
                          {/* Top-3 Candidates as 1-Click Chips */}
                          {cell.candidates.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <span className="text-[11px] app-muted">候选推荐：</span>
                              {cell.candidates.slice(0, 3).map((cand, idx) => {
                                const isSelected =
                                  state.selectedCategory === cand.category &&
                                  state.selectedItemName === cand.itemName;
                                return (
                                  <button
                                    key={`${cand.category}-${cand.itemName}-${idx}`}
                                    type="button"
                                    onClick={() =>
                                      updateReviewCell(cellKey, (prev) => ({
                                        ...prev,
                                        selectedCategory: cand.category,
                                        selectedItemName: cand.itemName,
                                        rememberTemplate: prev.userTouchedRemember
                                          ? prev.rememberTemplate
                                          : defaultRememberForCategory(cand.category),
                                      }))
                                    }
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors ${
                                      isSelected
                                        ? 'border-blue-500 bg-blue-600 text-white shadow-sm'
                                        : 'stall-glass-panel hover:border-blue-500/50'
                                    }`}
                                  >
                                    {isSelected && <Check className="h-2.5 w-2.5" />}
                                    <span>{cand.itemName}</span>
                                    <span className="opacity-75 font-mono text-[10px]">
                                      {Math.round(cand.confidence * 100)}%
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Interactive Selector & Learn Template Controls (only when pending) */}
                  {!isConfirmed && !isSkipped && (
                    <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--app-border)' }}>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                        <div className={isStackable ? 'sm:col-span-9' : 'sm:col-span-12'}>
                          <CatalogItemPicker
                            catalog={catalog}
                            category={state.selectedCategory}
                            value={state.selectedItemName}
                            compact
                            onChange={(nextCat, nextName) =>
                              updateReviewCell(cellKey, (prev) => ({
                                ...prev,
                                selectedCategory: nextCat,
                                selectedItemName: nextName,
                                rememberTemplate: prev.userTouchedRemember
                                  ? prev.rememberTemplate
                                  : defaultRememberForCategory(nextCat),
                              }))
                            }
                          />
                        </div>

                        {isStackable && (
                          <div className="sm:col-span-3">
                            <label className="block text-[10px] app-muted mb-1">
                              堆叠数量
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={999}
                              value={state.quantity}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                updateReviewCell(cellKey, (prev) => ({
                                  ...prev,
                                  quantity: Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1,
                                }));
                              }}
                              className="app-input w-full py-1.5 text-xs font-mono text-center tabular-nums"
                            />
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <label
                          className={`inline-flex items-center gap-1.5 select-none ${
                            cell.cropDataUrl
                              ? 'cursor-pointer app-secondary'
                              : 'opacity-50 cursor-not-allowed app-muted'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={!cell.cropDataUrl || state.learning}
                            checked={Boolean(cell.cropDataUrl) && state.rememberTemplate}
                            onChange={(e) =>
                              updateReviewCell(cellKey, (prev) => ({
                                ...prev,
                                rememberTemplate: e.target.checked,
                                userTouchedRemember: true,
                              }))
                            }
                            className="h-3.5 w-3.5 accent-blue-600"
                          />
                          <span className="font-medium">记住此图标模板（下次自动识别）</span>
                        </label>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={state.learning}
                            onClick={() =>
                              updateReviewCell(cellKey, (prev) => ({
                                ...prev,
                                decision: 'skipped',
                              }))
                            }
                            className="app-btn-secondary py-1 px-2 text-xs"
                          >
                            忽略
                          </button>
                          <button
                            type="button"
                            disabled={!state.selectedItemName.trim() || state.learning}
                            onClick={() => void handleConfirmReviewCell(cell, cellKey)}
                            className="app-btn-primary py-1 px-2.5 text-xs"
                          >
                            {state.learning ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            确认加入
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Editable Summary Items Table */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold flex items-center gap-1.5">
            <Layers className="h-4 w-4 text-blue-500" />
            <span>
              待写入库存清单（{editableItems.length} 种物品 · 共{' '}
              <span className="font-mono tabular-nums">{totalUnits}</span> 件）
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowAddInline((prev) => !prev)}
            className="app-btn-secondary py-1 px-2.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            补充漏识物品
          </button>
        </div>

        {showAddInline && (
          <div className="stall-glass-panel p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-8">
                <CatalogItemPicker
                  catalog={catalog}
                  category={manualCategory}
                  value={manualItemName}
                  compact
                  onChange={(cat, name) => {
                    setManualCategory(cat);
                    setManualItemName(name);
                  }}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] app-muted mb-1">数量</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={manualQty}
                  onChange={(e) => setManualQty(Math.max(1, Number(e.target.value) || 1))}
                  className="app-input w-full py-1.5 text-xs font-mono text-center"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="button"
                  disabled={!manualItemName.trim()}
                  onClick={handleAddManualRow}
                  className="app-btn-primary w-full py-1.5 text-xs"
                >
                  加入清单
                </button>
              </div>
            </div>
          </div>
        )}

        {editableItems.length === 0 ? (
          <div className="stall-glass-panel p-5 text-center text-xs app-muted">
            当前待写入清单为空。请在上方确认低置信度格子，或点击「补充漏识物品」手动添加。
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {editableItems.map((row) => (
              <div
                key={row.key}
                className="stall-glass-panel px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold truncate flex items-center gap-1.5">
                    <span className="truncate">{row.itemName}</span>
                    {row.source === 'reviewed' && (
                      <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                        已校对
                      </span>
                    )}
                    {row.source === 'manual' && (
                      <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30 shrink-0">
                        手动
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] app-muted flex items-center gap-1.5 mt-0.5">
                    <span>{formatCategoryDisplay(row.category)}</span>
                    {row.minConfidence !== undefined && (
                      <span className="font-mono">
                        · 置信 {Math.round(row.minConfidence * 100)}%
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAdjustSummaryRow(row.key, -1)}
                    className="h-6 w-6 rounded border flex items-center justify-center hover:bg-slate-500/15 transition-colors"
                    style={{ borderColor: 'var(--app-border)' }}
                    aria-label={`减少 ${row.itemName} 数量`}
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <span className="w-7 text-center font-mono font-bold tabular-nums">
                    {row.quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleAdjustSummaryRow(row.key, 1)}
                    className="h-6 w-6 rounded border flex items-center justify-center hover:bg-slate-500/15 transition-colors"
                    style={{ borderColor: 'var(--app-border)' }}
                    aria-label={`增加 ${row.itemName} 数量`}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveSummaryRow(row.key)}
                    className="h-6 w-6 rounded flex items-center justify-center text-red-500 hover:bg-red-500/15 transition-colors ml-0.5"
                    title="移除该物品"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Collapsible Ignored Non-Target Cells */}
      {ignoredCells.length > 0 && (
        <div
          className="rounded-lg border px-3 py-2 text-xs"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <button
            type="button"
            onClick={() => setIgnoredOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 app-muted hover:text-current transition-colors"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <EyeOff className="h-3.5 w-3.5" />
              已自动过滤 {ignoredCells.length} 个非目标格子（如法宝碎片、杂物）
            </span>
            {ignoredOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {ignoredOpen && (
            <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {ignoredCells.map(({ cell, cellKey }) => (
                <div
                  key={cellKey}
                  className="stall-glass-panel p-2 flex items-center gap-2.5 text-[11px] app-muted"
                >
                  {cell.cropDataUrl && (
                    <img
                      src={cell.cropDataUrl}
                      alt="已忽略格子"
                      className="h-9 w-9 rounded object-contain bg-slate-950/80 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium app-secondary truncate">
                      {formatGridLabel(cell.grid)} 第{cell.row + 1}行 第{cell.col + 1}列
                      {cell.rawOcrText ? ` · ${cell.rawOcrText}` : ''}
                    </div>
                    <div className="truncate opacity-90">
                      {cell.ignoreReason || '非当前目标摆摊分类物品'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Commit Action Bar */}
      <div
        className="pt-3.5 border-t flex flex-wrap items-center justify-between gap-3"
        style={{ borderColor: 'var(--app-border)' }}
      >
        <div className="text-xs app-muted">
          {pendingReviewCount > 0 ? (
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              提示：尚有 {pendingReviewCount} 个待核对格子未确认，可直接提交当前清单或先在上方一键确认。
            </span>
          ) : replaceTargetCategory ? (
            <span>
              单分类识别（<strong>{formatCategoryDisplay(replaceTargetCategory)}</strong>）：单页仓库推荐「覆盖」，多页仓库推荐「追加累加」。
            </span>
          ) : (
            <span>
              当前清单包含多个分类（{uniqueCategories.map(formatCategoryDisplay).join(' + ')}），请使用「追加累加」。
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={committing || editableItems.length === 0}
            onClick={() =>
              void onCommit('merge', undefined, buildCommitPatches())
            }
            className={
              replaceTargetCategory
                ? 'app-btn-secondary py-2 px-3.5 text-xs'
                : 'app-btn-primary py-2 px-3.5 text-xs'
            }
            title="将清单中的数量累加到该账号现有库存上，适合多页仓库连续粘贴"
          >
            {committing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            追加累加到该账号库存
          </button>

          <button
            type="button"
            disabled={committing || !replaceTargetCategory}
            onClick={() =>
              void onCommit(
                'replace_category',
                replaceTargetCategory ?? undefined,
                buildCommitPatches(),
              )
            }
            className={
              replaceTargetCategory
                ? 'app-btn-primary py-2 px-3.5 text-xs'
                : 'app-btn-secondary py-2 px-3.5 text-xs'
            }
            title={
              replaceTargetCategory
                ? `用本次清单完整覆盖「${activeMeta.shortBadge}」的「${formatCategoryDisplay(replaceTargetCategory)}」库存`
                : '仅在清单属于单一分类时支持按分类覆盖'
            }
          >
            {committing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            {editableItems.length === 0 && replaceTargetCategory
              ? '清空该账号此分类库存'
              : '覆盖该账号此分类库存'}
            {replaceTargetCategory ? `（${formatCategoryDisplay(replaceTargetCategory)}）` : ''}
          </button>
        </div>
      </div>
    </section>
  );
}
