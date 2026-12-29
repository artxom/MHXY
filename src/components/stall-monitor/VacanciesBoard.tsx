import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  Loader2,
  Radar,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  SquadSlotNumber,
  StallCategoryName,
  StallMonitorLatestResult,
  StallSellableMatch,
  StallVacancyHit,
} from '@shared/types';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import { formatDateTime } from '@/store/format';
import {
  CATEGORY_OPTIONS,
  compactItemNameKey,
  formatCategoryDisplay,
  formatPriceRange,
  normalizeCategoryKey,
} from './previewData';

const ERROR_CODE_LABELS: Record<string, string> = {
  missing_permissions: '缺少 macOS 系统权限',
  window_not_found: '未检测到梦幻西游客户端',
  window_minimized: '游戏窗口不可见或已最小化',
  screen_unrecognized: '游戏界面状态无法识别',
  screen_locked: '系统处于锁屏状态',
  aborted: '已手动终止扫描',
  cancelled: '已手动终止扫描',
  helper_error: 'macOS 辅助组件异常',
};

function formatDuration(seconds: number | undefined | null): string {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds) || seconds <= 0) {
    return '—';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)} 秒`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins} 分 ${secs} 秒`;
}

function formatChannelName(channel: string): string {
  if (channel === 'macos') return 'macOS 本地通知';
  if (channel === 'bark') return 'Bark 推送';
  if (channel.startsWith('bark[')) return `Bark ${channel.slice(4)}`;
  return channel;
}

interface VacanciesBoardProps {
  latest: StallMonitorLatestResult | null;
  sellableMatches: StallSellableMatch[];
  controlsDisabled: boolean;
  isScanning: boolean;
  triggeringScan: boolean;
  busyDecrementKey: string | null;
  onScanNow: () => void;
  onDecrementHolder: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => void;
  onSelectSlot: (slot: SquadSlotNumber) => void;
}

export function VacanciesBoard({
  latest,
  sellableMatches,
  controlsDisabled,
  isScanning,
  triggeringScan,
  busyDecrementKey,
  onScanNow,
  onDecrementHolder,
  onSelectSlot,
}: VacanciesBoardProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | StallCategoryName>('all');
  const [onlySellable, setOnlySellable] = useState(false);

  const vacancies = latest?.vacancies ?? [];

  // Map normalized (category, itemName) -> sellable match for fast inline badge rendering
  const sellableLookup = useMemo(() => {
    const map = new Map<string, StallSellableMatch>();
    for (const match of sellableMatches) {
      map.set(`${match.category}::${compactItemNameKey(match.itemName)}`, match);
    }
    return map;
  }, [sellableMatches]);

  const getRowSellableMatch = (hit: StallVacancyHit): StallSellableMatch | undefined => {
    const cat = normalizeCategoryKey(hit.category);
    return sellableLookup.get(`${cat}::${compactItemNameKey(hit.itemName)}`);
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const hit of vacancies) {
      const normCat = normalizeCategoryKey(hit.category);
      counts[normCat] = (counts[normCat] ?? 0) + 1;
    }
    return counts;
  }, [vacancies]);

  const effectiveCategoryFilter: 'all' | StallCategoryName =
    categoryFilter !== 'all' && (categoryCounts[categoryFilter] ?? 0) > 0
      ? categoryFilter
      : 'all';

  const groupedVacancies = useMemo(() => {
    const map = new Map<string, StallVacancyHit[]>();
    const canonicalOrder: string[] = ['低级兽诀', '低级内丹', '法宝'];
    for (const hit of vacancies) {
      const normCat = normalizeCategoryKey(hit.category);
      if (effectiveCategoryFilter !== 'all' && normCat !== effectiveCategoryFilter) continue;
      if (onlySellable && !getRowSellableMatch(hit)) continue;
      const list = map.get(normCat) ?? [];
      list.push(hit);
      map.set(normCat, list);
    }
    const orderedKeys = [
      ...canonicalOrder.filter((k) => map.has(k)),
      ...Array.from(map.keys()).filter((k) => !canonicalOrder.includes(k)),
    ];
    return orderedKeys.map((catKey) => ({
      key: catKey,
      displayName: formatCategoryDisplay(catKey),
      items: map.get(catKey) ?? [],
    }));
  }, [vacancies, effectiveCategoryFilter, onlySellable, sellableLookup]);

  return (
    <section className="hig-glass-card p-5 space-y-4">
      {/* Section Header + Filter Pills */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="hig-section-title flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#ff9500] dark:text-[#ff9f0a]" />
            最新一轮可转金空位看板
          </h2>
          <p className="hig-caption mt-0.5">
            仅展示本服摆摊「1/1 页」且仍有空位（&lt; 8 格）的物品；五开持仓已实时标注。
          </p>
        </div>

        {vacancies.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlySellable((prev) => !prev)}
              className={`hig-filter-pill hig-num ${
                onlySellable ? 'hig-filter-pill-green-active' : ''
              }`}
            >
              <Flame
                className={`h-3 w-3 ${
                  onlySellable ? 'text-white' : 'text-[#ff9500] dark:text-[#ff9f0a]'
                }`}
              />
              仅看可出货 ({sellableMatches.length})
            </button>

            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`hig-filter-pill hig-num ${
                effectiveCategoryFilter === 'all' ? 'hig-filter-pill-active' : ''
              }`}
            >
              全部 ({vacancies.length})
            </button>

            {CATEGORY_OPTIONS.map((opt) => {
              const cnt = categoryCounts[opt.value] ?? 0;
              if (cnt === 0) return null;
              const active = effectiveCategoryFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCategoryFilter(opt.value)}
                  className={`hig-filter-pill hig-num ${
                    active ? 'hig-filter-pill-active' : ''
                  }`}
                >
                  {opt.label} ({cnt})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Top KPI Bento Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="hig-well px-3.5 py-3 space-y-1">
          <div className="text-[11px] font-medium app-muted">上次扫描时间</div>
          <div className="text-[13px] font-bold hig-num truncate">
            {latest?.scannedAt ? formatDateTime(latest.scannedAt) : '尚未扫描'}
          </div>
        </div>

        <div className="hig-well px-3.5 py-3 space-y-1">
          <div className="text-[11px] font-medium app-muted">扫描耗时</div>
          <div className="text-[13px] font-bold hig-num">
            {formatDuration(latest?.durationSeconds)}
          </div>
        </div>

        <div className="hig-well px-3.5 py-3 space-y-1">
          <div className="text-[11px] font-medium app-muted">总扫描项数</div>
          <div className="text-[13px] font-bold hig-num">
            {latest && latest.status !== 'never_run' ? `${latest.totalScanned} 项` : '—'}
          </div>
        </div>

        <div
          className="rounded-[14px] px-3.5 py-3 space-y-0.5 transition-colors"
          style={
            (latest?.vacantCount ?? 0) > 0
              ? {
                  background:
                    'linear-gradient(135deg, rgba(52, 199, 89, 0.16) 0%, rgba(255, 149, 0, 0.08) 100%)',
                  border: '0.5px solid var(--hig-green-border)',
                }
              : {
                  backgroundColor: 'var(--hig-well-bg)',
                  border: '0.5px solid var(--hig-well-border)',
                }
          }
        >
          <div className="text-[11px] font-medium app-muted flex items-center justify-between gap-1">
            <span>可转金空位数</span>
            {(latest?.newCount ?? 0) > 0 && (
              <span className="hig-pill hig-pill-orange text-[10px] py-0 px-1.5 hig-num">
                新增 {latest?.newCount}
              </span>
            )}
          </div>
          <div
            className={`text-xl font-extrabold leading-tight tracking-tight hig-num ${
              (latest?.vacantCount ?? 0) > 0
                ? 'text-[#248a3d] dark:text-[#30d158]'
                : ''
            }`}
          >
            {latest && latest.status !== 'never_run' ? latest.vacantCount : '0'}
          </div>
        </div>
      </div>

      {/* Error or Locked Banner */}
      {latest?.status === 'error' && (
        <div
          className="rounded-[14px] px-4 py-3 text-xs flex items-start gap-2.5"
          style={{
            backgroundColor: 'var(--hig-red-soft)',
            border: '0.5px solid var(--hig-red-border)',
            color: 'var(--hig-red)',
          }}
        >
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <div className="font-bold flex flex-wrap items-center gap-2">
              <span>
                上次扫描发生错误
                {latest.errorCode && ERROR_CODE_LABELS[latest.errorCode]
                  ? `：${ERROR_CODE_LABELS[latest.errorCode]}`
                  : ''}
              </span>
              {latest.errorCode && (
                <code className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 text-[10px] font-mono">
                  {latest.errorCode}
                </code>
              )}
            </div>
            {latest.errorMessage && (
              <div className="break-words opacity-95">{latest.errorMessage}</div>
            )}
          </div>
        </div>
      )}

      {latest?.status === 'skipped_locked' && (
        <div
          className="rounded-[14px] px-4 py-3 text-xs flex items-center gap-2.5"
          style={{
            backgroundColor: 'var(--hig-orange-soft)',
            border: '0.5px solid var(--hig-orange-border)',
            color: 'var(--hig-orange)',
          }}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>最近一轮计划扫描因 macOS 锁屏而自动跳过，解锁后下一轮将继续正常运行。</span>
        </div>
      )}

      {/* Last Scan Notification Delivery Strip */}
      {latest && latest.notificationResults.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="app-muted font-medium">本轮推送记录</span>
          {latest.notificationResults.map((nr, i) => (
            <span
              key={`${nr.channel}-${i}`}
              title={nr.error || nr.detail || ''}
              className={`hig-pill ${nr.ok ? 'hig-pill-green' : 'hig-pill-red'}`}
            >
              {nr.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
              {formatChannelName(nr.channel)}
            </span>
          ))}
        </div>
      )}

      {/* iOS Inset-Grouped Transaction-Style Vacancies Lists */}
      {groupedVacancies.length === 0 ? (
        onlySellable && vacancies.length > 0 ? (
          <div className="hig-well p-7 text-center space-y-2.5">
            <div className="text-sm font-bold">当前筛选下无可出货空位</div>
            <p className="hig-caption">
              本轮共有 {vacancies.length} 个摆摊空位，但当前筛选分类下暂无五开库存命中。
            </p>
            <button
              type="button"
              onClick={() => setOnlySellable(false)}
              className="hig-btn hig-btn-secondary hig-btn-sm"
            >
              显示全部空位 ({vacancies.length})
            </button>
          </div>
        ) : (
          <div className="hig-well p-8 text-center space-y-3">
            <div className="mx-auto h-11 w-11 rounded-full bg-[#007aff]/[0.12] text-[#007aff] dark:text-[#0a84ff] flex items-center justify-center">
              <Radar className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-bold">
                {!latest || latest.status === 'never_run'
                  ? '尚未执行过本服摆摊扫描'
                  : '当前本服摆摊第一页暂无空位'}
              </div>
              <p className="hig-caption max-w-md mx-auto">
                {!latest || latest.status === 'never_run'
                  ? '确保《梦幻西游》客户端已登录并完成环境体检后，点击下方按钮即可开始首次全量巡检。'
                  : `最近一轮已完整扫描 ${latest.totalScanned} 项，目前均已满 8 格或超过 1 页。`}
              </p>
            </div>
            <div>
              <button
                type="button"
                disabled={controlsDisabled || isScanning || triggeringScan}
                onClick={onScanNow}
                className="hig-btn hig-btn-primary hig-btn-sm"
              >
                {isScanning || triggeringScan ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isScanning ? '正在扫描中…' : '即刻检查'}
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {groupedVacancies.map((group) => (
            <div key={group.key} className="hig-inset-group">
              {/* Group Category Header */}
              <div className="hig-inset-header px-4 py-2.5 flex items-center justify-between text-xs font-semibold">
                <span className="tracking-tight">{group.displayName}</span>
                <span className="hig-pill hig-pill-green text-[11px] hig-num">
                  {group.items.length} 项空位
                </span>
              </div>

              {/* Apple Pay Transaction-Style Rows */}
              <div>
                {group.items.map((hit, idx) => {
                  const occupied = Math.max(0, Math.min(8, hit.occupiedSlots));
                  const empty = Math.max(0, hit.emptySlots);
                  const matched = getRowSellableMatch(hit);
                  const normCat = normalizeCategoryKey(hit.category);

                  return (
                    <div
                      key={`${group.key}-${hit.itemName}-${idx}`}
                      className={`hig-inset-row px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 ${
                        matched ? 'hig-inset-row-sellable' : ''
                      }`}
                    >
                      {/* Left: Crisp Static ItemIcon + Item Title + Status Pill + Inline Holders */}
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <ItemIcon
                          category={normCat}
                          itemName={hit.itemName}
                          size="md"
                          highlight={matched ? 'sellable' : 'vacant'}
                          className="shrink-0"
                        />

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13.5px] font-bold tracking-[-0.012em] truncate">
                              {hit.itemName}
                            </span>

                            {hit.isNew ? (
                              <span className="hig-pill hig-pill-orange text-[10px] py-0 px-1.5">
                                新增
                              </span>
                            ) : (
                              <span className="hig-pill hig-pill-neutral text-[10px] py-0 px-1.5">
                                持续
                              </span>
                            )}

                            {matched && (
                              <span className="hig-pill hig-pill-green text-[10px] py-0 px-1.5">
                                <Flame className="h-2.5 w-2.5 text-[#ff9500] dark:text-[#ff9f0a]" />
                                有现货
                              </span>
                            )}
                          </div>

                          {/* Minimalist 8-Dot Gauge + Pagination */}
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <div
                              className="hig-slot-dots"
                              title={`已占 ${occupied} 格，空余 ${empty} 格`}
                            >
                              {Array.from({ length: 8 }).map((_, slotIdx) => (
                                <span
                                  key={slotIdx}
                                  className={`hig-slot-dot ${
                                    slotIdx < occupied
                                      ? 'hig-slot-dot-occupied'
                                      : 'hig-slot-dot-empty'
                                  }`}
                                />
                              ))}
                            </div>
                            <span className="hig-num">
                              <span className="app-muted">{occupied}/8</span>
                              <span className="app-muted mx-1">·</span>
                              <span className="font-semibold text-[#248a3d] dark:text-[#30d158]">
                                空{empty}格
                              </span>
                            </span>
                            {hit.paginationText && (
                              <span className="text-[10.5px] hig-num app-muted">
                                ({hit.paginationText})
                              </span>
                            )}
                          </div>

                          {/* Inline Holder Mini-Pass Chips (when sellable) */}
                          {matched && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              {matched.holders.map((holder) => {
                                const slotMeta = getSquadSlotMeta(holder.slot);
                                const chipKey = `${holder.slot}|${normCat}|${matched.itemName}`;
                                const busy = busyDecrementKey === chipKey;
                                return (
                                  <span
                                    key={chipKey}
                                    className="inline-flex items-center rounded-full text-[10.5px] overflow-hidden"
                                    style={{
                                      backgroundColor: `${slotMeta.accentColor}16`,
                                      border: `0.5px solid ${slotMeta.accentColor}48`,
                                    }}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => onSelectSlot(holder.slot)}
                                      className={`pl-2 pr-1.5 py-0.5 font-semibold hover:opacity-80 ${slotMeta.accentTextClass}`}
                                      title={`切换至 ${slotMeta.displayTitle}`}
                                    >
                                      {slotMeta.shortBadge}{' '}
                                      <span className="hig-num font-bold">×{holder.quantity}</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        onDecrementHolder(
                                          holder.slot,
                                          normCat,
                                          matched.itemName,
                                        )
                                      }
                                      className="px-1.5 py-0.5 bg-[#34c759] hover:bg-[#2db84e] dark:bg-[#30d158] dark:hover:bg-[#4cd964] text-white font-bold transition-colors disabled:opacity-60"
                                      title={`已上架 1 件，从 ${slotMeta.shortBadge} 扣减`}
                                    >
                                      {busy ? '…' : '-1'}
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Right: Bold Tabular-Nums Price Range */}
                      <div className="text-right shrink-0 pl-2">
                        <div className="text-[13.5px] font-bold hig-num tracking-tight whitespace-nowrap">
                          {formatPriceRange(hit)}
                        </div>
                        <div className="text-[10.5px] app-muted">当前摆摊区间</div>
                      </div>
                    </div>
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
