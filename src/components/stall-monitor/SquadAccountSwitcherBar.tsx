import { useRef, useState } from 'react';
import {
  ClipboardPaste,
  Flame,
  ImagePlus,
  Keyboard,
  Loader2,
  Package,
  Sparkles,
  Upload,
} from 'lucide-react';
import type {
  SquadSlotNumber,
  StallCategoryName,
  StallInventoryState,
  StallSellableMatch,
} from '@shared/types';
import {
  SQUAD_INVENTORY_SLOTS,
  getSquadSlotMeta,
} from '@/assets/squad-backdrops';

interface SquadAccountSwitcherBarProps {
  activeSlot: SquadSlotNumber;
  onSelectSlot: (slot: SquadSlotNumber) => void;
  inventory: StallInventoryState;
  sellableMatches: StallSellableMatch[];
  categoryHint: 'auto' | StallCategoryName;
  onCategoryHintChange: (hint: 'auto' | StallCategoryName) => void;
  includeBag: boolean;
  onIncludeBagChange: (include: boolean) => void;
  parsing: boolean;
  isElectron: boolean;
  onImageFileSelected: (file: File, source: 'file' | 'drop') => void;
  onSimulatePreviewParse?: () => void;
}

export function SquadAccountSwitcherBar({
  activeSlot,
  onSelectSlot,
  inventory,
  sellableMatches,
  categoryHint,
  onCategoryHintChange,
  includeBag,
  onIncludeBagChange,
  parsing,
  isElectron,
  onImageFileSelected,
  onSimulatePreviewParse,
}: SquadAccountSwitcherBarProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const activeMeta = getSquadSlotMeta(activeSlot);

  // Count how many sellable vacant items each account currently holds
  const sellableCountBySlot: Record<SquadSlotNumber, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };
  for (const match of sellableMatches) {
    for (const holder of match.holders) {
      sellableCountBySlot[holder.slot] = (sellableCountBySlot[holder.slot] ?? 0) + 1;
    }
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    const imgFile = files.find((f) => f.type.startsWith('image/'));
    if (imgFile) {
      onImageFileSelected(imgFile, 'drop');
    }
  };

  return (
    <section className="stall-glass-card overflow-hidden">
      {/* Top Bar: 5-Account Hotkey Switcher */}
      <div className="p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-semibold">
            <Keyboard className="h-3.5 w-3.5 text-blue-500" />
            <span>五开仓库账号秒切</span>
            <span className="text-[11px] font-normal app-muted">
              任意位置直接按键盘 <kbd className="px-1.5 py-0.5 rounded app-panel font-mono text-[10px] font-bold">1</kbd>–<kbd className="px-1.5 py-0.5 rounded app-panel font-mono text-[10px] font-bold">5</kbd> 切换当前号，无需点击输入框
            </span>
          </div>

          <div className="flex items-center gap-2 text-[11px] app-muted">
            <span className="inline-flex items-center gap-1">
              <Package className="h-3 w-3" />
              五开总库存 <strong className="font-mono tabular-nums" style={{ color: 'var(--app-text)' }}>{inventory.totalItems}</strong> 件
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {SQUAD_INVENTORY_SLOTS.map((slotMeta) => {
            const isActive = slotMeta.slot === activeSlot;
            const acc = inventory.accounts[slotMeta.slot];
            const itemCount = acc?.totalCount ?? 0;
            const sellableCnt = sellableCountBySlot[slotMeta.slot] ?? 0;

            return (
              <button
                key={slotMeta.slot}
                type="button"
                onClick={() => onSelectSlot(slotMeta.slot)}
                className={`group relative text-left rounded-xl border px-3 py-2.5 transition-all duration-200 focus:outline-none ${
                  isActive
                    ? 'shadow-md'
                    : 'stall-glass-panel hover:border-slate-400/60 dark:hover:border-slate-500/70'
                }`}
                style={
                  isActive
                    ? {
                        borderColor: slotMeta.accentColor,
                        background: `linear-gradient(135deg, ${slotMeta.accentColor}22 0%, ${slotMeta.accentColor}0d 100%)`,
                        boxShadow: `0 0 0 1px ${slotMeta.accentColor}55, 0 8px 20px -8px ${slotMeta.accentColor}66`,
                      }
                    : undefined
                }
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <kbd
                      className={`h-6 w-6 rounded-lg font-mono text-xs font-extrabold flex items-center justify-center shrink-0 transition-transform ${
                        isActive ? 'text-white scale-105 shadow-sm' : 'app-panel app-secondary group-hover:scale-105'
                      }`}
                      style={
                        isActive
                          ? { backgroundColor: slotMeta.accentColor }
                          : undefined
                      }
                    >
                      {slotMeta.slot}
                    </kbd>

                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold flex items-center gap-1 leading-tight">
                        <span
                          style={isActive ? { color: slotMeta.accentColor } : undefined}
                          className={isActive ? 'font-bold' : 'app-secondary'}
                        >
                          {slotMeta.speedLabel}·{slotMeta.roleLabel}
                        </span>
                      </div>
                      <div className="text-xs font-bold truncate mt-0.5">
                        {slotMeta.shortSect} {slotMeta.characterName}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-2 pt-1.5 border-t flex items-center justify-between gap-1 text-[11px]"
                  style={{ borderColor: isActive ? `${slotMeta.accentColor}30` : 'var(--app-border)' }}
                >
                  <span className="app-muted tabular-nums">
                    库存 <strong className="font-mono" style={{ color: 'var(--app-text)' }}>{itemCount}</strong> 件
                  </span>

                  {sellableCnt > 0 ? (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 shrink-0">
                      <Flame className="h-2.5 w-2.5 text-amber-500" />
                      可卖 {sellableCnt}
                    </span>
                  ) : (
                    <span className="text-[10px] app-muted">
                      {isActive ? '当前号' : '点击切号'}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Attached Zero-Friction Screenshot Paste & Dropzone Strip */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`px-3.5 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 transition-colors ${
          dragActive ? 'bg-blue-500/15' : ''
        }`}
        style={{
          borderColor: dragActive ? activeMeta.accentColor : 'var(--app-border)',
          backgroundColor: dragActive
            ? `${activeMeta.accentColor}1a`
            : undefined,
        }}
      >
        {/* Left: Target Account & Zero-Friction Paste Hint */}
        <div className="flex flex-wrap items-center gap-2.5 min-w-0 text-xs">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold border shrink-0"
            style={{
              backgroundColor: `${activeMeta.accentColor}18`,
              borderColor: `${activeMeta.accentColor}55`,
              color: activeMeta.accentColor,
            }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: activeMeta.accentColor }}
            />
            录入目标：{activeMeta.shortBadge} {activeMeta.characterName}
          </span>

          {parsing ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-blue-600 dark:text-blue-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在视觉识别仓库格子与图标模板…
            </span>
          ) : dragActive ? (
            <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: activeMeta.accentColor }}>
              <Upload className="h-3.5 w-3.5 animate-bounce" />
              松开鼠标立即识别并导入「{activeMeta.shortBadge}」
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 app-secondary">
              <ClipboardPaste className="h-3.5 w-3.5 text-blue-500 shrink-0" />
              <span>
                直接按 <kbd className="px-1.5 py-0.5 rounded app-panel font-mono text-[10px] font-bold">⌘V</kbd> / <kbd className="px-1.5 py-0.5 rounded app-panel font-mono text-[10px] font-bold">Ctrl+V</kbd> 粘贴仓库截图，或拖入图片自动识别
              </span>
            </span>
          )}
        </div>

        {/* Right: Category Override + includeBag + File Picker */}
        <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
          <select
            value={categoryHint}
            onChange={(e) =>
              onCategoryHintChange(e.target.value as 'auto' | StallCategoryName)
            }
            disabled={parsing}
            aria-label="截图分类预设"
            className="app-input py-1 px-2 text-xs"
            title="默认自动识别仓库页签分类，也可手动指定"
          >
            <option value="auto">分类：自动识别</option>
            <option value="低级兽诀">指定：低级兽诀</option>
            <option value="低级内丹">指定：低级内丹</option>
            <option value="法宝">指定：法宝精华</option>
          </select>

          <label
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border stall-glass-panel cursor-pointer select-none"
            title="开启后将同时解析截图右侧的角色包裹区域（默认关闭，仅解析左侧仓库）"
          >
            <input
              type="checkbox"
              checked={includeBag}
              disabled={parsing}
              onChange={(e) => onIncludeBagChange(e.target.checked)}
              className="h-3.5 w-3.5 accent-blue-600"
            />
            <span className="font-medium app-secondary whitespace-nowrap">同时解析右侧包裹</span>
          </label>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onImageFileSelected(file, 'file');
              }
              e.target.value = '';
            }}
          />

          <button
            type="button"
            disabled={parsing}
            onClick={() => fileInputRef.current?.click()}
            className="app-btn-secondary py-1 px-2.5 text-xs"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            选择截图
          </button>

          {!isElectron && onSimulatePreviewParse && (
            <button
              type="button"
              disabled={parsing}
              onClick={onSimulatePreviewParse}
              className="app-btn-primary py-1 px-2.5 text-xs"
              title="浏览器预览模式：一键体验仓库截图识别、低置信度人工校对与图标模板学习"
            >
              <Sparkles className="h-3.5 w-3.5" />
              模拟识别示例
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
