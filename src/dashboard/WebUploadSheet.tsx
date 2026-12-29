import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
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
  formatCategoryDisplay,
} from '@/components/stall-monitor/previewData';
import type {
  InventoryApplyMode,
  InventoryItemPatch,
  InventoryParsedCell,
  InventoryParseResult,
  SquadSlotNumber,
  StallCategoryName,
} from '@shared/types';
import {
  BridgeUnauthorizedError,
  callBridgeVlmCells,
  callBridgeVlmFull,
  learnCloudTemplate,
} from './bridgeClient';
import { parseWarehouseScreenshot } from './parser';
import { buildCellsContactSheet, compressImageForVlm } from './parser/contactSheet';
import type { CloudCustomTemplateRef } from './parser/templateMatcher';

interface QueueItem {
  id: string;
  label: string;
  file?: File;
  sourceDataUrl: string | null;
  status: 'queued' | 'parsing' | 'vlm_running' | 'done' | 'error';
  progressText?: string;
  error?: string;
  result: InventoryParseResult | null;
  vlmUsed?: boolean;
}

interface ReviewDecisionState {
  selectedCategory: StallCategoryName;
  selectedItemName: string;
  quantity: number;
  rememberTemplate: boolean;
  userTouchedRemember: boolean;
  decision: 'pending' | 'confirmed' | 'skipped';
  learning: boolean;
  learnedText?: string;
  aiNote?: string;
  confirmedItem?: {
    category: StallCategoryName;
    itemName: string;
    quantity: number;
  };
}

interface EditableSummaryRow {
  key: string;
  category: StallCategoryName;
  itemName: string;
  quantity: number;
  source: 'auto' | 'reviewed' | 'manual' | 'vlm';
}

interface WebUploadSheetProps {
  open: boolean;
  initialSlot: SquadSlotNumber;
  initialFiles?: File[];
  bridgeUrl: string;
  passcode: string;
  unlocked: boolean;
  vlmConfigured: boolean;
  customTemplates: readonly CloudCustomTemplateRef[];
  onClose: () => void;
  onRequestUnlock: (reason: string) => void;
  onUnauthorized: () => void;
  onTemplateLearned: (ref: CloudCustomTemplateRef) => void;
  onCommit: (
    slot: SquadSlotNumber,
    mode: InventoryApplyMode,
    category: StallCategoryName | undefined,
    items: InventoryItemPatch[],
  ) => Promise<void>;
  onToast: (tone: 'success' | 'info' | 'error', title: string, detail?: string) => void;
}

function defaultRemember(category: StallCategoryName): boolean {
  return category === '低级内丹' || category === '法宝';
}

function makeReviewCellKey(queueId: string, cell: InventoryParsedCell, idx: number): string {
  return `${queueId}::${cell.grid}-${cell.row}-${cell.col}-${idx}`;
}

function formatGridLabel(grid: InventoryParsedCell['grid']): string {
  if (grid === 'warehouse') return '仓库';
  if (grid === 'bag') return '包裹';
  return '局部';
}

export function WebUploadSheet({
  open,
  initialSlot,
  initialFiles,
  bridgeUrl,
  passcode,
  unlocked,
  vlmConfigured,
  customTemplates,
  onClose,
  onRequestUnlock,
  onUnauthorized,
  onTemplateLearned,
  onCommit,
  onToast,
}: WebUploadSheetProps) {
  const [targetSlot, setTargetSlot] = useState<SquadSlotNumber>(initialSlot);
  const [categoryHint, setCategoryHint] = useState<'auto' | StallCategoryName>('auto');
  const [includeBag, setIncludeBag] = useState(false);
  const [autoAiAssist, setAutoAiAssist] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [reviewMap, setReviewMap] = useState<Record<string, ReviewDecisionState>>({});
  const [manualDeltas, setManualDeltas] = useState<
    Record<string, { category: StallCategoryName; itemName: string; delta: number }>
  >({});

  // Inline manual add inside upload review
  const [addInlineOpen, setAddInlineOpen] = useState(false);
  const [inlineCategory, setInlineCategory] = useState<StallCategoryName>('低级兽诀');
  const [inlineItemName, setInlineItemName] = useState('');
  const [inlineQty, setInlineQty] = useState(1);

  const [runningVlmCells, setRunningVlmCells] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [confirmReplaceSlot, setConfirmReplaceSlot] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const parsingLockRef = useRef(false);
  const consumedInitialRef = useRef<File[] | undefined>(undefined);

  useEffect(() => {
    setTargetSlot(initialSlot);
  }, [initialSlot]);

  // Helper to seed review state entries for newly parsed cells
  const registerReviewEntriesForItem = useCallback(
    (queueId: string, result: InventoryParseResult) => {
      setReviewMap((prev) => {
        const next = { ...prev };
        result.cells.forEach((cell, idx) => {
          if (!cell.needsReview) return;
          const key = makeReviewCellKey(queueId, cell, idx);
          if (next[key]) return;
          const defCat: StallCategoryName =
            cell.category ??
            cell.candidates[0]?.category ??
            result.detectedCategory ??
            '低级内丹';
          const defName = cell.itemName ?? cell.candidates[0]?.itemName ?? '';
          next[key] = {
            selectedCategory: defCat,
            selectedItemName: defName,
            quantity: Math.max(1, Math.floor(cell.quantity || 1)),
            rememberTemplate: defaultRemember(defCat),
            userTouchedRemember: false,
            decision: 'pending',
            learning: false,
          };
        });
        return next;
      });
    },
    [],
  );

  // Append files into batch queue
  const enqueueFiles = useCallback((files: FileList | File[]) => {
    const arr = Array.from(files).filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif)$/i.test(f.name),
    );
    if (arr.length === 0) return;

    const newItems: QueueItem[] = arr.map((file, idx) => ({
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${idx}`,
      label: file.name || `截图 ${idx + 1}`,
      file,
      sourceDataUrl: null,
      status: 'queued',
      result: null,
    }));
    setQueue((prev) => [...prev, ...newItems]);
  }, []);

  // Consume initial pasted files if sheet was opened via global Ctrl+V
  useEffect(() => {
    if (!open) return;
    if (initialFiles && initialFiles.length > 0 && consumedInitialRef.current !== initialFiles) {
      consumedInitialRef.current = initialFiles;
      enqueueFiles(initialFiles);
    }
  }, [open, initialFiles, enqueueFiles]);

  // Run pending VLM assist on a specific set of review entries
  const runVlmAssistOnKeys = useCallback(
    async (
      targets: Array<{
        key: string;
        queueId: string;
        cell: InventoryParsedCell;
        categoryHint?: StallCategoryName;
      }>,
    ) => {
      if (targets.length === 0) return;
      if (!unlocked || !bridgeUrl || !passcode) {
        onRequestUnlock('使用云端 AI 视觉补认需先输入编辑口令解锁');
        return;
      }
      setRunningVlmCells(true);
      try {
        const sheet = await buildCellsContactSheet(
          targets
            .filter((t) => Boolean(t.cell.cropDataUrl))
            .map((t) => ({
              cellId: t.key,
              cropDataUrl: t.cell.cropDataUrl!,
              categoryHint: t.categoryHint ?? t.cell.category ?? undefined,
            })),
        );

        const res = await callBridgeVlmCells(bridgeUrl, passcode, {
          imageDataUrl: sheet.imageDataUrl,
          categoryHint: categoryHint !== 'auto' ? categoryHint : undefined,
          cells: sheet.cellsMeta,
        });

        let resolvedCount = 0;
        let ignoredCount = 0;

        setReviewMap((prev) => {
          const next = { ...prev };
          for (const pred of res.predictions) {
            const cur = next[pred.cellId];
            if (!cur || cur.decision !== 'pending') continue;
            if (pred.isNonTarget) {
              ignoredCount += 1;
              next[pred.cellId] = {
                ...cur,
                decision: 'skipped',
                aiNote: `AI 判定非目标：${pred.reason || '杂物/碎片'}`,
              };
            } else if (pred.category && pred.itemName) {
              resolvedCount += 1;
              const qty = pred.category === '法宝' ? Math.max(1, pred.quantity || 1) : 1;
              next[pred.cellId] = {
                ...cur,
                selectedCategory: pred.category,
                selectedItemName: pred.itemName,
                quantity: qty,
                decision: pred.confidence >= 0.72 ? 'confirmed' : 'pending',
                aiNote: `AI (${res.model}) 识别：${pred.itemName} (${Math.round(pred.confidence * 100)}%)`,
                confirmedItem:
                  pred.confidence >= 0.72
                    ? { category: pred.category, itemName: pred.itemName, quantity: qty }
                    : undefined,
              };
            }
          }
          return next;
        });

        onToast(
          'success',
          'AI 补认完成',
          `自动确认 ${resolvedCount} 格${ignoredCount > 0 ? `，忽略非目标 ${ignoredCount} 格` : ''}`,
        );
      } catch (err) {
        if (err instanceof BridgeUnauthorizedError) {
          onUnauthorized();
          onRequestUnlock('口令已失效，请重新输入口令');
        } else {
          onToast('error', 'AI 补认失败', err instanceof Error ? err.message : String(err));
        }
      } finally {
        setRunningVlmCells(false);
      }
    },
    [
      bridgeUrl,
      categoryHint,
      onRequestUnlock,
      onToast,
      onUnauthorized,
      passcode,
      unlocked,
    ],
  );

  // Sequential queue processor (prevents iPhone Safari memory spikes when selecting 5+ photos!)
  useEffect(() => {
    if (!open) return;
    if (parsingLockRef.current) return;
    const nextItem = queue.find((q) => q.status === 'queued');
    if (!nextItem || !nextItem.file) return;

    parsingLockRef.current = true;
    const targetId = nextItem.id;
    const file = nextItem.file;

    void (async () => {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === targetId
            ? { ...q, status: 'parsing', progressText: '正在定位仓库网格…' }
            : q,
        ),
      );

      try {
        const parsed = await parseWarehouseScreenshot(file, {
          categoryHint,
          includeBag,
          customTemplates,
          onProgress: (msg) => {
            setQueue((prev) =>
              prev.map((q) => (q.id === targetId ? { ...q, progressText: msg } : q)),
            );
          },
        });

        setQueue((prev) =>
          prev.map((q) =>
            q.id === targetId
              ? {
                  ...q,
                  status: 'done',
                  progressText: undefined,
                  sourceDataUrl: parsed.sourceDataUrl,
                  result: parsed.result,
                }
              : q,
          ),
        );
        registerReviewEntriesForItem(targetId, parsed.result);

        // Optional auto AI assist on pending review cells
        if (autoAiAssist && vlmConfigured && unlocked) {
          const pendingTargets = parsed.result.cells
            .map((cell, idx) => ({
              key: makeReviewCellKey(targetId, cell, idx),
              queueId: targetId,
              cell,
              categoryHint: parsed.result.detectedCategory ?? undefined,
            }))
            .filter((t) => t.cell.needsReview && Boolean(t.cell.cropDataUrl));
          if (pendingTargets.length > 0) {
            await runVlmAssistOnKeys(pendingTargets);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setQueue((prev) =>
          prev.map((q) =>
            q.id === targetId
              ? { ...q, status: 'error', progressText: undefined, error: msg }
              : q,
          ),
        );
      } finally {
        parsingLockRef.current = false;
      }
    })();
  }, [
    autoAiAssist,
    categoryHint,
    customTemplates,
    includeBag,
    open,
    queue,
    registerReviewEntriesForItem,
    runVlmAssistOnKeys,
    unlocked,
    vlmConfigured,
  ]);

  // Keyboard shortcuts while open: 1-5 to switch target slot, Esc to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) {
        return;
      }
      if (e.key >= '1' && e.key <= '5') {
        setTargetSlot(Number(e.key) as SquadSlotNumber);
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const cb = e.clipboardData;
      if (!cb) return;
      const files: File[] = [];
      for (const item of Array.from(cb.items ?? [])) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        enqueueFiles(files);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [enqueueFiles, onClose, open]);

  // Collect all review cells across all finished queue items
  const allReviewEntries = useMemo(() => {
    const out: Array<{
      key: string;
      queueId: string;
      imageIndex: number;
      cell: InventoryParsedCell;
      detectedCategory: StallCategoryName | null;
    }> = [];
    queue.forEach((qItem, qIdx) => {
      if (!qItem.result) return;
      qItem.result.cells.forEach((cell, cIdx) => {
        if (!cell.needsReview) return;
        out.push({
          key: makeReviewCellKey(qItem.id, cell, cIdx),
          queueId: qItem.id,
          imageIndex: qIdx + 1,
          cell,
          detectedCategory: qItem.result?.detectedCategory ?? null,
        });
      });
    });
    return out;
  }, [queue]);

  const pendingReviewEntries = useMemo(
    () =>
      allReviewEntries.filter(
        (e) => (reviewMap[e.key]?.decision ?? 'pending') === 'pending',
      ),
    [allReviewEntries, reviewMap],
  );

  // Aggregate final editable items from: matched cells + confirmed review cells + manual deltas
  const editableSummary: EditableSummaryRow[] = useMemo(() => {
    const map = new Map<string, EditableSummaryRow>();

    const add = (
      category: StallCategoryName,
      itemName: string,
      qty: number,
      source: EditableSummaryRow['source'],
    ) => {
      if (!itemName.trim() || qty === 0) return;
      const key = `${category}::${itemName}`;
      const prev = map.get(key);
      if (prev) {
        prev.quantity += qty;
      } else {
        map.set(key, { key, category, itemName, quantity: qty, source });
      }
    };

    for (const qItem of queue) {
      if (!qItem.result) continue;
      if (qItem.result.cells.length > 0) {
        for (const cell of qItem.result.cells) {
          if (cell.status === 'matched' && !cell.needsReview && cell.category && cell.itemName) {
            add(
              cell.category,
              cell.itemName,
              Math.max(1, Math.floor(cell.quantity || 1)),
              qItem.vlmUsed ? 'vlm' : 'auto',
            );
          }
        }
      } else {
        // Full-image VLM results populate summary directly
        for (const s of qItem.result.summary) {
          add(s.category, s.itemName, Math.max(1, Math.floor(s.quantity || 1)), 'vlm');
        }
      }
    }

    for (const entry of allReviewEntries) {
      const state = reviewMap[entry.key];
      if (state?.decision === 'confirmed' && state.confirmedItem) {
        add(
          state.confirmedItem.category,
          state.confirmedItem.itemName,
          state.confirmedItem.quantity,
          'reviewed',
        );
      }
    }

    for (const deltaRec of Object.values(manualDeltas)) {
      add(deltaRec.category, deltaRec.itemName, deltaRec.delta, 'manual');
    }

    const catRank: Record<StallCategoryName, number> = {
      低级兽诀: 0,
      低级内丹: 1,
      法宝: 2,
    };

    return Array.from(map.values())
      .filter((r) => r.quantity > 0)
      .sort((a, b) => {
        const cd = catRank[a.category] - catRank[b.category];
        if (cd !== 0) return cd;
        return a.itemName.localeCompare(b.itemName, 'zh-CN');
      });
  }, [allReviewEntries, manualDeltas, queue, reviewMap]);

  const totalUnits = editableSummary.reduce((s, r) => s + r.quantity, 0);
  const uniqueCategories = useMemo(() => {
    const set = new Set<StallCategoryName>();
    for (const r of editableSummary) set.add(r.category);
    return Array.from(set);
  }, [editableSummary]);

  const singleReplaceCat: StallCategoryName | null =
    uniqueCategories.length === 1 ? uniqueCategories[0] : null;

  const isAnyParsing = queue.some(
    (q) => q.status === 'queued' || q.status === 'parsing' || q.status === 'vlm_running',
  );

  const handleFullVlmReparse = async (qItem: QueueItem) => {
    if (!qItem.sourceDataUrl) return;
    if (!unlocked || !bridgeUrl || !passcode) {
      onRequestUnlock('使用 AI 重识整图需先输入编辑口令解锁');
      return;
    }

    setQueue((prev) =>
      prev.map((q) =>
        q.id === qItem.id
          ? { ...q, status: 'vlm_running', progressText: '正在调用云端视觉大模型重识整图…' }
          : q,
      ),
    );

    try {
      const compressed = await compressImageForVlm(qItem.sourceDataUrl, 1600, 0.88);
      const res = await callBridgeVlmFull(bridgeUrl, passcode, {
        imageDataUrl: compressed,
        categoryHint: categoryHint !== 'auto' ? categoryHint : undefined,
        includeBag,
      });

      const vlmResult: InventoryParseResult = {
        ok: true,
        imageWidth: qItem.result?.imageWidth ?? 0,
        imageHeight: qItem.result?.imageHeight ?? 0,
        layoutMode: qItem.result?.layoutMode ?? 'full_window',
        detectedCategory: res.detectedCategory,
        warehouseTabText: res.warehouseTabText,
        paginationText: res.paginationText,
        includeBag,
        elapsedMs: 0,
        cells: [],
        summary: res.items.map((it) => ({
          category: it.category,
          itemName: it.itemName,
          quantity: it.quantity,
          slotCount: 1,
          minConfidence: it.confidence,
          avgConfidence: it.confidence,
        })),
        stats: {
          totalCellsScanned: res.items.length,
          occupiedCells: res.items.length,
          matchedCells: res.items.length,
          lowConfidenceCells: 0,
          unrecognizedCells: 0,
          ignoredCells: 0,
        },
        warnings: [],
      };

      // Clear previous review entries belonging to this queue item
      setReviewMap((prev) => {
        const next: Record<string, ReviewDecisionState> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!k.startsWith(`${qItem.id}::`)) next[k] = v;
        }
        return next;
      });

      setQueue((prev) =>
        prev.map((q) =>
          q.id === qItem.id
            ? {
                ...q,
                status: 'done',
                progressText: undefined,
                result: vlmResult,
                vlmUsed: true,
              }
            : q,
        ),
      );
      onToast(
        'success',
        `AI 重识完成 (${res.model})`,
        `识别到 ${res.items.length} 种物品，共 ${res.items.reduce((s, x) => s + x.quantity, 0)} 件`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setQueue((prev) =>
        prev.map((q) =>
          q.id === qItem.id ? { ...q, status: 'done', progressText: undefined } : q,
        ),
      );
      if (err instanceof BridgeUnauthorizedError) {
        onUnauthorized();
        onRequestUnlock('口令已失效，请重新输入口令');
      } else {
        onToast('error', 'AI 重识整图失败', msg);
      }
    }
  };

  const handleConfirmReviewCell = async (key: string, cell: InventoryParsedCell) => {
    const st = reviewMap[key];
    if (!st || !st.selectedItemName.trim()) return;
    const qty = st.selectedCategory === '法宝' ? Math.max(1, Math.floor(st.quantity || 1)) : 1;
    let learnedText: string | undefined;

    if (st.rememberTemplate && cell.cropDataUrl && unlocked && bridgeUrl && passcode) {
      setReviewMap((prev) => ({
        ...prev,
        [key]: { ...prev[key], learning: true },
      }));
      try {
        const res = await learnCloudTemplate(bridgeUrl, passcode, {
          category: st.selectedCategory,
          itemName: st.selectedItemName,
          imageDataUrl: cell.cropDataUrl,
        });
        learnedText = `已同步云端模板（累计 ${res.templateCount} 个）`;
        onTemplateLearned({
          id: res.template.id,
          category: st.selectedCategory,
          itemName: st.selectedItemName,
          imageUrl: res.template.image_url,
        });
      } catch (err) {
        learnedText = `云端模板保存失败：${err instanceof Error ? err.message : '稍后重试'}`;
      }
    }

    setReviewMap((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        learning: false,
        decision: 'confirmed',
        learnedText: learnedText ?? prev[key].learnedText,
        confirmedItem: {
          category: prev[key].selectedCategory,
          itemName: prev[key].selectedItemName,
          quantity: qty,
        },
      },
    }));
  };

  const handleAdjustSummaryRow = (row: EditableSummaryRow, delta: number) => {
    setManualDeltas((prev) => {
      const existing = prev[row.key];
      const nextDelta = (existing?.delta ?? 0) + delta;
      return {
        ...prev,
        [row.key]: {
          category: row.category,
          itemName: row.itemName,
          delta: nextDelta,
        },
      };
    });
  };

  const handleAddInlineRow = () => {
    if (!inlineItemName.trim()) return;
    const key = `${inlineCategory}::${inlineItemName.trim()}`;
    const addQty = Math.max(1, Math.floor(inlineQty || 1));
    setManualDeltas((prev) => ({
      ...prev,
      [key]: {
        category: inlineCategory,
        itemName: inlineItemName.trim(),
        delta: (prev[key]?.delta ?? 0) + addQty,
      },
    }));
    setInlineItemName('');
    setInlineQty(1);
    setAddInlineOpen(false);
  };

  const handleRemoveQueueItem = (id: string) => {
    setQueue((prev) => prev.filter((q) => q.id !== id));
    setReviewMap((prev) => {
      const next: Record<string, ReviewDecisionState> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(`${id}::`)) next[k] = v;
      }
      return next;
    });
  };

  const handleExecuteCommit = async (
    mode: InventoryApplyMode,
    category?: StallCategoryName,
  ) => {
    if (!unlocked) {
      onRequestUnlock('写入云端库存需先输入短口令解锁（已识别的内容不会丢失）');
      return;
    }
    if (editableSummary.length === 0 && mode === 'merge') return;
    setCommitting(true);
    try {
      await onCommit(
        targetSlot,
        mode,
        category,
        editableSummary.map((r) => ({
          category: r.category,
          itemName: r.itemName,
          quantity: r.quantity,
        })),
      );
      setQueue([]);
      setReviewMap({});
      setManualDeltas({});
      setConfirmReplaceSlot(false);
      onClose();
    } finally {
      setCommitting(false);
    }
  };

  if (!open) return null;

  const activeMeta = getSquadSlotMeta(targetSlot);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="上传仓库截图并解析"
    >
      <div
        onClick={onClose}
        className="apple-sheet-backdrop fixed inset-0 bg-black/50 dark:bg-black/75 backdrop-blur-md"
      />

      <div className="apple-sheet-panel relative z-10 w-full sm:max-w-[820px] max-h-[92vh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.5)] overflow-hidden">
        {/* Mobile Grabber */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <span className="h-1 w-9 rounded-full bg-black/20 dark:bg-white/25" />
        </div>

        {/* Sticky Sheet Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--apple-separator)] shrink-0">
          <div className="min-w-0">
            <h2 className="apple-title text-[16.5px] font-bold text-[var(--apple-label)] flex items-center gap-2">
              <Upload className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
              <span>上传仓库截图（Windows / iPhone 通用）</span>
            </h2>
            <p className="text-[11.5px] text-[var(--apple-label-secondary)] mt-0.5">
              支持 Windows Ctrl+V / 拖拽与 iPhone 相册多选；纯浏览器离线解析，低置信格子支持 AI 补认
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭上传面板"
            className="h-8 w-8 rounded-full bg-black/[0.08] dark:bg-white/[0.12] text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)] flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* 1. Target Squad Account Selector (1-5) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[var(--apple-label-secondary)]">
                写入目标账号（可按键盘 1–5 切换）
              </span>
              <span
                className="font-bold text-[12px]"
                style={{ color: activeMeta.accentColor }}
              >
                当前：{activeMeta.displayTitle}
              </span>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
              {SQUAD_INVENTORY_SLOTS.map((meta) => {
                const selected = meta.slot === targetSlot;
                return (
                  <button
                    key={meta.slot}
                    type="button"
                    onClick={() => setTargetSlot(meta.slot)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold shrink-0 transition-all ${
                      selected
                        ? 'text-white shadow-sm'
                        : 'bg-white dark:bg-[#2C2C2E] text-[var(--apple-label)] border border-black/[0.06] dark:border-white/[0.08]'
                    }`}
                    style={selected ? { backgroundColor: meta.accentColor } : undefined}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor: selected ? '#ffffff' : meta.accentColor,
                      }}
                    />
                    <span>
                      {meta.shortBadge} {meta.characterName}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Parse Options + Multi-Photo Drop/Select Zone */}
          <div className="rounded-[20px] bg-white dark:bg-[#2C2C2E] p-4 border border-black/[0.05] dark:border-white/[0.08] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar">
                <span className="text-[var(--apple-label-secondary)] font-medium shrink-0">
                  分类提示
                </span>
                <button
                  type="button"
                  onClick={() => setCategoryHint('auto')}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold shrink-0 ${
                    categoryHint === 'auto'
                      ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                      : 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--apple-label-secondary)]'
                  }`}
                >
                  自动识别
                </button>
                {CATEGORY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setCategoryHint(opt.value)}
                    className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold shrink-0 ${
                      categoryHint === opt.value
                        ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                        : 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--apple-label-secondary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[12px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[var(--apple-label-secondary)]">
                  <input
                    type="checkbox"
                    checked={includeBag}
                    onChange={(e) => setIncludeBag(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#007AFF]"
                  />
                  <span>含右侧「我的包裹」</span>
                </label>

                {vlmConfigured && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[#AF52DE] dark:text-[#DA8FFF] font-medium">
                    <input
                      type="checkbox"
                      checked={autoAiAssist}
                      onChange={(e) => setAutoAiAssist(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#AF52DE]"
                    />
                    <span>低置信自动 AI 补认</span>
                  </label>
                )}
              </div>
            </div>

            {/* Drop / Paste / Multi-File Button */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (e.dataTransfer.files?.length) {
                  enqueueFiles(e.dataTransfer.files);
                }
              }}
              className={`rounded-[16px] border-2 border-dashed p-5 text-center transition-colors ${
                dragActive
                  ? 'border-[#007AFF] bg-[#007AFF]/[0.08]'
                  : 'border-black/[0.12] dark:border-white/[0.15] bg-[#F2F2F7]/70 dark:bg-[#1C1C1E]/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    enqueueFiles(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] px-4 py-2 text-[13.5px] font-semibold text-white shadow-sm hover:opacity-90 active:opacity-80"
                >
                  <ImagePlus className="h-4 w-4" />
                  选择截图（支持相册一次多选）
                </button>
                <p className="text-[11.5px] text-[var(--apple-label-secondary)]">
                  Windows 可直接按 <kbd className="rounded bg-black/[0.08] dark:bg-white/[0.12] px-1.5 py-0.5 font-mono text-[10.5px]">Ctrl+V</kbd> 粘贴或拖入多张图；iPhone 支持整屏横屏原图直接上传
                </p>
              </div>
            </div>
          </div>

          {/* 3. Batch Queue Status Cards */}
          {queue.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[12.5px] font-bold text-[var(--apple-label)]">
                  已加入队列（{queue.length} 张截图）
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setQueue([]);
                    setReviewMap({});
                    setManualDeltas({});
                  }}
                  className="text-[11.5px] font-medium text-[#FF3B30] dark:text-[#FF6961] hover:underline"
                >
                  清空队列
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {queue.map((qItem, idx) => (
                  <div
                    key={qItem.id}
                    className="rounded-[16px] bg-white dark:bg-[#2C2C2E] p-3 border border-black/[0.06] dark:border-white/[0.08] flex items-start gap-3"
                  >
                    <div className="h-14 w-20 rounded-[10px] overflow-hidden bg-black/80 shrink-0 flex items-center justify-center">
                      {qItem.sourceDataUrl ? (
                        <img
                          src={qItem.sourceDataUrl}
                          alt={qItem.label}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Loader2 className="h-4 w-4 animate-spin text-white/60" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[12.5px] font-semibold text-[var(--apple-label)] truncate">
                          图{idx + 1} · {qItem.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveQueueItem(qItem.id)}
                          aria-label="移除该图"
                          className="text-[var(--apple-label-tertiary)] hover:text-[#FF3B30] p-0.5 shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {qItem.status === 'queued' && (
                        <div className="text-[11.5px] text-[var(--apple-label-secondary)]">
                          排队等待解析…
                        </div>
                      )}
                      {(qItem.status === 'parsing' || qItem.status === 'vlm_running') && (
                        <div className="flex items-center gap-1.5 text-[11.5px] text-[#007AFF] dark:text-[#409CFF] font-medium">
                          <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                          <span className="truncate">{qItem.progressText || '解析中…'}</span>
                        </div>
                      )}
                      {qItem.status === 'error' && (
                        <div className="text-[11.5px] text-[#FF3B30] dark:text-[#FF6961] break-words">
                          {qItem.error || '解析失败'}
                        </div>
                      )}
                      {qItem.status === 'done' && qItem.result && (
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {qItem.result.detectedCategory && (
                              <span className="rounded-full bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/20 px-2 py-0.5 font-semibold text-[#0066D6] dark:text-[#409CFF]">
                                {formatCategoryDisplay(qItem.result.detectedCategory)}
                              </span>
                            )}
                            {qItem.vlmUsed && (
                              <span className="rounded-full bg-[#AF52DE]/15 px-2 py-0.5 font-semibold text-[#AF52DE] dark:text-[#DA8FFF]">
                                AI 整图
                              </span>
                            )}
                            <span className="apple-tabular text-[#1D8A3E] dark:text-[#30D158] font-medium">
                              命中 {qItem.result.stats.matchedCells}
                            </span>
                            {qItem.result.stats.lowConfidenceCells +
                              qItem.result.stats.unrecognizedCells >
                              0 && (
                              <span className="apple-tabular text-[#C26A00] dark:text-[#FFB340] font-semibold">
                                待核对{' '}
                                {qItem.result.stats.lowConfidenceCells +
                                  qItem.result.stats.unrecognizedCells}
                              </span>
                            )}
                          </div>

                          {vlmConfigured && qItem.sourceDataUrl && (
                            <button
                              type="button"
                              onClick={() => void handleFullVlmReparse(qItem)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#AF52DE] dark:text-[#DA8FFF] hover:underline"
                            >
                              <Wand2 className="h-3 w-3" />
                              AI 重识整张图
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 4. Low-Confidence / Unrecognized Cells Review + 1-Click AI Assist */}
          {allReviewEntries.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#C26A00] dark:text-[#FFB340]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    待人工核对格子（剩 {pendingReviewEntries.length}/{allReviewEntries.length} 格）
                  </span>
                </div>

                {vlmConfigured && pendingReviewEntries.length > 0 && (
                  <button
                    type="button"
                    disabled={runningVlmCells}
                    onClick={() =>
                      void runVlmAssistOnKeys(
                        pendingReviewEntries.map((e) => ({
                          key: e.key,
                          queueId: e.queueId,
                          cell: e.cell,
                          categoryHint: e.detectedCategory ?? undefined,
                        })),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#AF52DE] dark:bg-[#BF5AF2] px-3 py-1 text-[12px] font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
                  >
                    {runningVlmCells ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    AI 补认全部待核对项 ({pendingReviewEntries.length})
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {allReviewEntries.map(({ key, imageIndex, cell }) => {
                  const st = reviewMap[key];
                  if (!st) return null;
                  const isConfirmed = st.decision === 'confirmed';
                  const isSkipped = st.decision === 'skipped';
                  const isStackable = st.selectedCategory === '法宝';

                  return (
                    <div
                      key={key}
                      className={`rounded-[16px] p-3.5 border space-y-2.5 ${
                        isConfirmed
                          ? 'bg-[#34C759]/[0.08] border-[#34C759]/40'
                          : isSkipped
                            ? 'bg-white/60 dark:bg-[#2C2C2E]/50 border-black/[0.06] dark:border-white/[0.06] opacity-65'
                            : 'bg-white dark:bg-[#2C2C2E] border-[#FF9500]/45'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div className="h-14 w-14 rounded-[12px] overflow-hidden bg-black/85 border border-white/10 shrink-0 flex items-center justify-center">
                          {cell.cropDataUrl ? (
                            <img
                              src={cell.cropDataUrl}
                              alt="格子缩略图"
                              className="h-full w-full object-contain"
                            />
                          ) : (
                            <span className="text-[10px] text-white/40">无图</span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[12px] font-bold text-[var(--apple-label)]">
                              图{imageIndex} · {formatGridLabel(cell.grid)} {cell.row + 1}行
                              {cell.col + 1}列
                            </span>
                            {(isConfirmed || isSkipped) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setReviewMap((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...prev[key],
                                      decision: 'pending',
                                      confirmedItem: undefined,
                                    },
                                  }))
                                }
                                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#007AFF] dark:text-[#409CFF] hover:underline"
                              >
                                <RotateCcw className="h-3 w-3" />
                                撤销
                              </button>
                            )}
                          </div>

                          {cell.rawOcrText && (
                            <div className="text-[11px] font-mono text-[var(--apple-label-secondary)]">
                              OCR: 「{cell.rawOcrText}」
                            </div>
                          )}
                          {st.aiNote && (
                            <div className="text-[11px] font-medium text-[#AF52DE] dark:text-[#DA8FFF]">
                              {st.aiNote}
                            </div>
                          )}

                          {isConfirmed && st.confirmedItem ? (
                            <div className="text-[12px] font-semibold text-[#1D8A3E] dark:text-[#30D158] space-y-0.5">
                              <div className="flex items-center gap-1">
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                已确认：{st.confirmedItem.itemName} ×{st.confirmedItem.quantity}
                              </div>
                              {st.learnedText && (
                                <div className="text-[11px] flex items-center gap-1 font-normal opacity-90">
                                  <BookmarkCheck className="h-3 w-3 shrink-0" />
                                  {st.learnedText}
                                </div>
                              )}
                            </div>
                          ) : isSkipped ? (
                            <div className="text-[11.5px] text-[var(--apple-label-secondary)]">
                              已忽略（不写入库存）
                            </div>
                          ) : (
                            cell.candidates.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {cell.candidates.slice(0, 3).map((cand, ci) => {
                                  const active =
                                    st.selectedCategory === cand.category &&
                                    st.selectedItemName === cand.itemName;
                                  return (
                                    <button
                                      key={`${cand.itemName}-${ci}`}
                                      type="button"
                                      onClick={() =>
                                        setReviewMap((prev) => ({
                                          ...prev,
                                          [key]: {
                                            ...prev[key],
                                            selectedCategory: cand.category,
                                            selectedItemName: cand.itemName,
                                            rememberTemplate: prev[key].userTouchedRemember
                                              ? prev[key].rememberTemplate
                                              : defaultRemember(cand.category),
                                          },
                                        }))
                                      }
                                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                                        active
                                          ? 'bg-[#007AFF] text-white'
                                          : 'bg-black/[0.06] dark:bg-white/[0.1] text-[var(--apple-label)]'
                                      }`}
                                    >
                                      {cand.itemName} {Math.round(cand.confidence * 100)}%
                                    </button>
                                  );
                                })}
                              </div>
                            )
                          )}
                        </div>
                      </div>

                      {!isConfirmed && !isSkipped && (
                        <div className="space-y-2 pt-2 border-t border-[var(--apple-separator)]">
                          <div className="flex items-end gap-2">
                            <div className="flex-1 min-w-0">
                              <CatalogItemPicker
                                catalog={FALLBACK_STALL_CATALOG}
                                category={st.selectedCategory}
                                value={st.selectedItemName}
                                compact
                                onChange={(nextCat, nextName) =>
                                  setReviewMap((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...prev[key],
                                      selectedCategory: nextCat,
                                      selectedItemName: nextName,
                                      rememberTemplate: prev[key].userTouchedRemember
                                        ? prev[key].rememberTemplate
                                        : defaultRemember(nextCat),
                                    },
                                  }))
                                }
                              />
                            </div>
                            {isStackable && (
                              <input
                                type="number"
                                min={1}
                                max={999}
                                value={st.quantity}
                                onChange={(e) =>
                                  setReviewMap((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...prev[key],
                                      quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                                    },
                                  }))
                                }
                                aria-label="堆叠数量"
                                className="hig-input w-16 py-1.5 text-xs text-center apple-tabular shrink-0"
                              />
                            )}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-[var(--apple-label-secondary)]">
                              <input
                                type="checkbox"
                                disabled={!cell.cropDataUrl || !unlocked || st.learning}
                                checked={Boolean(cell.cropDataUrl) && unlocked && st.rememberTemplate}
                                onChange={(e) =>
                                  setReviewMap((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...prev[key],
                                      rememberTemplate: e.target.checked,
                                      userTouchedRemember: true,
                                    },
                                  }))
                                }
                                className="h-3.5 w-3.5 accent-[#007AFF]"
                              />
                              <span>记住模板（云端共享）</span>
                            </label>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setReviewMap((prev) => ({
                                    ...prev,
                                    [key]: { ...prev[key], decision: 'skipped' },
                                  }))
                                }
                                className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-1 font-medium text-[var(--apple-label-secondary)]"
                              >
                                忽略
                              </button>
                              <button
                                type="button"
                                disabled={!st.selectedItemName.trim() || st.learning}
                                onClick={() => void handleConfirmReviewCell(key, cell)}
                                className="inline-flex items-center gap-1 rounded-full bg-[#34C759] dark:bg-[#30D158] px-3 py-1 font-semibold text-white dark:text-[#04210C] disabled:opacity-45"
                              >
                                {st.learning ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Check className="h-3 w-3" />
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

          {/* 5. Aggregated Editable Summary List */}
          {(queue.length > 0 || editableSummary.length > 0) && (
            <div className="rounded-[20px] bg-white dark:bg-[#2C2C2E] border border-black/[0.05] dark:border-white/[0.08] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[var(--apple-separator)]">
                <div className="flex items-center gap-2 text-[13px] font-bold text-[var(--apple-label)]">
                  <Layers className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  <span>
                    本次汇总待写入清单（{editableSummary.length} 种 · 共{' '}
                    <span className="apple-tabular">{totalUnits}</span> 件）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAddInlineOpen((p) => !p)}
                  className="inline-flex items-center gap-1 rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--apple-label)]"
                >
                  <Plus className="h-3 w-3" />
                  手动补一条
                </button>
              </div>

              {addInlineOpen && (
                <div className="p-3.5 border-b border-[var(--apple-separator)] bg-[#F2F2F7]/60 dark:bg-[#1C1C1E]/50 space-y-2.5">
                  <CatalogItemPicker
                    catalog={FALLBACK_STALL_CATALOG}
                    category={inlineCategory}
                    value={inlineItemName}
                    compact
                    onChange={(nextCat, nextName) => {
                      setInlineCategory(nextCat);
                      setInlineItemName(nextName);
                    }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px]">
                      <span className="text-[var(--apple-label-secondary)]">数量</span>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={inlineQty}
                        onChange={(e) =>
                          setInlineQty(Math.max(1, Math.floor(Number(e.target.value) || 1)))
                        }
                        className="hig-input w-16 py-1 text-xs text-center apple-tabular"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!inlineItemName.trim()}
                      onClick={handleAddInlineRow}
                      className="rounded-full bg-[#007AFF] px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-45"
                    >
                      加入汇总
                    </button>
                  </div>
                </div>
              )}

              {editableSummary.length === 0 ? (
                <div className="px-4 py-6 text-center text-[12.5px] text-[var(--apple-label-secondary)]">
                  {isAnyParsing
                    ? '正在解析截图，稍候自动汇总…'
                    : '尚未汇总到可写入物品；请先确认上方待核对格子，或点击「手动补一条」。'}
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto">
                  {editableSummary.map((row) => (
                    <div
                      key={row.key}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[var(--apple-separator)] last:border-b-0"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ItemIcon category={row.category} itemName={row.itemName} size="sm" />
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-semibold text-[var(--apple-label)] truncate">
                            {row.itemName}
                          </div>
                          <div className="text-[11px] text-[var(--apple-label-secondary)]">
                            {formatCategoryDisplay(row.category)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="inline-flex items-center rounded-full bg-black/[0.06] dark:bg-white/[0.1] p-0.5">
                          <button
                            type="button"
                            onClick={() => handleAdjustSummaryRow(row, -1)}
                            className="h-6 w-6 rounded-full flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                            aria-label="减少 1"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="w-8 text-center apple-tabular text-[13px] font-bold">
                            {row.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleAdjustSummaryRow(row, 1)}
                            className="h-6 w-6 rounded-full flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                            aria-label="增加 1"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleAdjustSummaryRow(row, -row.quantity)}
                          className="h-7 w-7 rounded-full flex items-center justify-center text-[#FF3B30] dark:text-[#FF6961] hover:bg-[#FF3B30]/[0.12]"
                          aria-label="移除该物品"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Commit Footer */}
        <div className="px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[var(--apple-separator)] bg-white/80 dark:bg-[#1C1C1E]/95 backdrop-blur-md shrink-0 space-y-2">
          {!unlocked && (
            <div className="flex items-center justify-between gap-2 text-[12px] text-[#C26A00] dark:text-[#FFB340]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                当前为只读模式，写入云端前需先输一次短口令
              </span>
              <button
                type="button"
                onClick={() => onRequestUnlock('输入编辑口令即可同步库存到云端')}
                className="shrink-0 font-bold text-[#007AFF] dark:text-[#409CFF] hover:underline"
              >
                立即解锁
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {confirmReplaceSlot ? (
              <div className="flex items-center gap-2 mr-auto text-[12px]">
                <span className="font-semibold text-[#FF3B30] dark:text-[#FF6961]">
                  确认清空并覆盖 {activeMeta.shortBadge} 全部库存？
                </span>
                <button
                  type="button"
                  disabled={committing || isAnyParsing}
                  onClick={() => void handleExecuteCommit('replace_slot')}
                  className="rounded-full bg-[#FF3B30] px-3 py-1.5 text-[12px] font-bold text-white"
                >
                  确认覆盖整号
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplaceSlot(false)}
                  className="rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-3 py-1.5 text-[12px] font-medium"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={committing || isAnyParsing || editableSummary.length === 0}
                onClick={() => setConfirmReplaceSlot(true)}
                className="rounded-full bg-[#FF3B30]/[0.1] dark:bg-[#FF453A]/[0.16] px-3.5 py-2 text-[12.5px] font-semibold text-[#C81E1E] dark:text-[#FF6961] hover:opacity-90 disabled:opacity-40"
              >
                覆盖整号
              </button>
            )}

            {singleReplaceCat && (
              <button
                type="button"
                disabled={committing || isAnyParsing || editableSummary.length === 0}
                onClick={() => void handleExecuteCommit('replace_category', singleReplaceCat)}
                className="rounded-full bg-black/[0.07] dark:bg-white/[0.12] px-3.5 py-2 text-[12.5px] font-semibold text-[var(--apple-label)] hover:opacity-85 disabled:opacity-40"
              >
                覆盖「{formatCategoryDisplay(singleReplaceCat)}」
              </button>
            )}

            <button
              type="button"
              disabled={committing || isAnyParsing || editableSummary.length === 0}
              onClick={() => void handleExecuteCommit('merge')}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] px-4 py-2 text-[13px] font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-45"
            >
              {committing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              合并累加到 {activeMeta.shortBadge}（{totalUnits} 件）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
