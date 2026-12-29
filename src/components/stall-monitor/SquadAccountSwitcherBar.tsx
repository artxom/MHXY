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
    <section className="hig-glass-card overflow-hidden">
      {/* Top Deck: Apple Wallet 5-Account Pass Cards */}
      <div className="p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-bold tracking-tight text-[13px]">
              <Keyboard className="h-3.5 w-3.5 text-[#007aff] dark:text-[#0a84ff]" />
              五开卡包 · 账号秒切
            </span>
            <span className="hig-caption hidden sm:inline">
              任意位置直接按 <kbd className="hig-kbd">1</kbd>–<kbd className="hig-kbd">5</kbd> 切换当前号，无需点击输入框
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="hig-pill hig-pill-neutral hig-num">
              <Package className="h-3 w-3 opacity-75" />
              五开总库存 <strong className="font-bold">{inventory.totalItems}</strong> 件
            </span>
          </div>
        </div>

        {/* 5 Tactile Apple Wallet Passes */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          {SQUAD_INVENTORY_SLOTS.map((slotMeta) => {
            const isActive = slotMeta.slot === activeSlot;
            const acc = inventory.accounts[slotMeta.slot];
            const itemCount = acc?.totalCount ?? 0;
            const distinctCount = acc?.distinctItemCount ?? 0;
            const sellableCnt = sellableCountBySlot[slotMeta.slot] ?? 0;

            return (
              <button
                key={slotMeta.slot}
                type="button"
                onClick={() => onSelectSlot(slotMeta.slot)}
                className={`hig-wallet-pass group text-left px-3.5 py-3 focus:outline-none ${
                  isActive ? 'hig-wallet-pass-active' : ''
                }`}
                style={
                  isActive
                    ? {
                        borderColor: `${slotMeta.accentColor}99`,
                        backgroundImage: `linear-gradient(140deg, ${slotMeta.accentColor}26 0%, ${slotMeta.accentColor}0d 58%, transparent 100%)`,
                        boxShadow: `0 0 0 1px ${slotMeta.accentColor}66, 0 14px 30px -12px ${slotMeta.accentColor}78, inset 0 0.5px 0 rgba(255,255,255,0.42)`,
                      }
                    : undefined
                }
              >
                {/* Delicate sect portrait watermark blended into the right edge of the Wallet Pass */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 right-0 w-24 bg-cover bg-right bg-no-repeat transition-opacity duration-300 ${
                    isActive ? 'opacity-[0.22] dark:opacity-[0.30]' : 'opacity-[0.10] dark:opacity-[0.16] group-hover:opacity-[0.18]'
                  }`}
                  style={{
                    backgroundImage: `url(${slotMeta.backdropUrl})`,
                    maskImage: 'linear-gradient(to left, black 18%, transparent 100%)',
                    WebkitMaskImage: 'linear-gradient(to left, black 18%, transparent 100%)',
                  }}
                />

                {/* Top accent bar on active pass */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 inset-x-3 h-[2px] rounded-b-full transition-opacity duration-200"
                  style={{
                    backgroundColor: slotMeta.accentColor,
                    opacity: isActive ? 0.95 : 0.28,
                  }}
                />

                <div className="relative z-10 flex flex-col justify-between gap-2.5">
                  {/* Pass Header: Hotkey Badge + Speed/Role + Character */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <kbd
                        className={`h-7 w-7 rounded-[10px] font-mono text-xs font-extrabold flex items-center justify-center shrink-0 transition-transform duration-200 ${
                          isActive
                            ? 'text-white scale-105'
                            : 'hig-well app-secondary group-hover:scale-105'
                        }`}
                        style={
                          isActive
                            ? {
                                backgroundColor: slotMeta.accentColor,
                                boxShadow: `0 4px 10px -2px ${slotMeta.accentColor}88`,
                              }
                            : undefined
                        }
                      >
                        {slotMeta.slot}
                      </kbd>

                      <div className="min-w-0">
                        <div className="text-[10.5px] font-semibold tracking-tight leading-tight flex items-center gap-1">
                          <span
                            className="h-1.5 w-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: slotMeta.accentColor }}
                          />
                          <span
                            style={isActive ? { color: slotMeta.accentColor } : undefined}
                            className={isActive ? 'font-bold' : 'app-muted'}
                          >
                            {slotMeta.speedLabel} · {slotMeta.roleLabel}
                          </span>
                        </div>
                        <div className="text-[13px] font-bold tracking-tight truncate mt-0.5">
                          {slotMeta.shortSect} {slotMeta.characterName}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Pass Footer: Inventory Count + Sellable Status Pill */}
                  <div
                    className="pt-2 border-t flex items-center justify-between gap-1.5 text-[11px]"
                    style={{
                      borderColor: isActive
                        ? `${slotMeta.accentColor}30`
                        : 'var(--hig-inset-divider)',
                    }}
                  >
                    <span className="hig-num app-muted truncate">
                      <strong
                        className="text-[12.5px] font-bold"
                        style={{ color: 'var(--hig-text-primary)' }}
                      >
                        {itemCount}
                      </strong>{' '}
                      件
                      {distinctCount > 0 && (
                        <span className="opacity-75"> · {distinctCount}种</span>
                      )}
                    </span>

                    {sellableCnt > 0 ? (
                      <span className="hig-pill hig-pill-green text-[10px] px-1.5 py-0.5 shrink-0 hig-num">
                        <Flame className="h-2.5 w-2.5 text-[#ff9500] dark:text-[#ff9f0a]" />
                        可卖 {sellableCnt}
                      </span>
                    ) : (
                      <span
                        className={`text-[10.5px] font-semibold shrink-0 ${
                          isActive ? '' : 'app-muted opacity-75'
                        }`}
                        style={isActive ? { color: slotMeta.accentColor } : undefined}
                      >
                        {isActive ? '当前激活' : '切号'}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Attached Zero-Friction Screenshot Paste & Dropzone Dock */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="px-4 sm:px-5 py-3 border-t flex flex-wrap items-center justify-between gap-3 transition-all duration-200"
        style={{
          borderColor: dragActive ? activeMeta.accentColor : 'var(--hig-inset-divider)',
          backgroundColor: dragActive
            ? `${activeMeta.accentColor}1c`
            : 'var(--hig-inset-header)',
        }}
      >
        {/* Left: Target Account Pill & Paste Guidance */}
        <div className="flex flex-wrap items-center gap-2.5 min-w-0 text-xs">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-semibold shrink-0"
            style={{
              backgroundColor: `${activeMeta.accentColor}1c`,
              border: `0.5px solid ${activeMeta.accentColor}55`,
              color: activeMeta.accentColor,
            }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor: activeMeta.accentColor,
                boxShadow: `0 0 8px ${activeMeta.accentColor}`,
              }}
            />
            录入目标：{activeMeta.shortBadge} {activeMeta.characterName}
          </span>

          {parsing ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#007aff] dark:text-[#0a84ff]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在视觉识别仓库格子与图标模板…
            </span>
          ) : dragActive ? (
            <span
              className="inline-flex items-center gap-1.5 font-semibold"
              style={{ color: activeMeta.accentColor }}
            >
              <Upload className="h-3.5 w-3.5 animate-bounce" />
              松开鼠标立即识别并导入「{activeMeta.shortBadge}」
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 app-secondary">
              <ClipboardPaste className="h-3.5 w-3.5 text-[#007aff] dark:text-[#0a84ff] shrink-0" />
              <span>
                直接按 <kbd className="hig-kbd">⌘V</kbd> / <kbd className="hig-kbd">Ctrl+V</kbd>{' '}
                粘贴仓库截图，或拖入图片自动识别
              </span>
            </span>
          )}
        </div>

        {/* Right: Category Preset + Include Bag Switch + File Picker */}
        <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
          <select
            value={categoryHint}
            onChange={(e) =>
              onCategoryHintChange(e.target.value as 'auto' | StallCategoryName)
            }
            disabled={parsing}
            aria-label="截图分类预设"
            className="hig-input py-1.5 pl-2.5 pr-8 text-xs font-medium"
            title="默认自动识别仓库页签分类，也可手动指定"
          >
            <option value="auto">分类：自动识别</option>
            <option value="低级兽诀">指定：低级兽诀</option>
            <option value="低级内丹">指定：低级内丹</option>
            <option value="法宝">指定：法宝精华</option>
          </select>

          <label
            className="hig-well inline-flex items-center gap-2 px-2.5 py-1 cursor-pointer select-none"
            title="开启后将同时解析截图右侧的角色包裹区域（默认关闭，仅解析左侧仓库）"
          >
            <span className="font-medium app-secondary whitespace-nowrap text-[11.5px]">
              同时解析右侧包裹
            </span>
            <input
              type="checkbox"
              checked={includeBag}
              disabled={parsing}
              onChange={(e) => onIncludeBagChange(e.target.checked)}
              className="hig-switch"
            />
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
            className="hig-btn hig-btn-secondary hig-btn-sm"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            选择截图
          </button>

          {!isElectron && onSimulatePreviewParse && (
            <button
              type="button"
              disabled={parsing}
              onClick={onSimulatePreviewParse}
              className="hig-btn hig-btn-primary hig-btn-sm"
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
